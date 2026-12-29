// Pure decision functions of the Hint_Request router (Requirements 32.1, 32.2, 32.5 to 32.10, 8.7, 8.8).
// The router holds at most one Deferred_Request per instance. Effects (selectClue, send, log) belong to the wrapper.

import { runSerial, gateReason, gapFor } from '../decisionEngine.js'
import { selectClue } from '../clueSelector.js'
import { commitClue, currentPuzzle } from '../progress.js'

/** @typedef {{ deferred: null | { requestId:string, createdAtMs:number, expiresAtMs:number, detected:number, atHead:number } }} RouterState */

/** @type {RouterState} */
export const initialRouterState = Object.freeze({ deferred: null })

/** @param {{ allowed:boolean, reason:string }} gate */
function blockedOutcome(gate) {
    return gate.reason === 'paused' ? 'paused' : 'blocked'
}

function gapElapsed(ctx) {
    return ctx.lastClueAtMs == null || ctx.nowMs - ctx.lastClueAtMs >= ctx.gapMs
}

/**
 * ev = { requestId, detected, atHead }
 * ctx = { nowMs, lastClueAtMs: number|null, gapMs, expiryMs, gate: { allowed, reason } }
 * @returns {{ state: RouterState, outcome: 'send'|'deferred'|'paused'|'blocked'|'coalesced' }}
 */
export function onGesture(state, ev, ctx) {
    if (!ctx.gate.allowed) {
        return { state, outcome: blockedOutcome(ctx.gate) }
    }
    if (state.deferred) {
        return { state, outcome: 'coalesced' }
    }
    if (gapElapsed(ctx)) {
        return { state, outcome: 'send' }
    }
    return {
        state: {
            deferred: {
                requestId: ev.requestId,
                createdAtMs: ctx.nowMs,
                expiresAtMs: ctx.nowMs + ctx.expiryMs,
                detected: ev.detected,
                atHead: ev.atHead,
            },
        },
        outcome: 'deferred',
    }
}

/**
 * Called on every engine tick and when lastClueAtMs changes.
 * @returns {{ state: RouterState, outcome: null|'send'|'expired'|'paused'|'blocked' }}
 */
export function onTick(state, ctx) {
    const d = state.deferred
    if (!d) return { state, outcome: null }
    // Expiry wins a tie with the gap.
    if (ctx.nowMs >= d.expiresAtMs) {
        return { state: { deferred: null }, outcome: 'expired' }
    }
    if (!gapElapsed(ctx)) {
        return { state, outcome: null }
    }
    if (!ctx.gate.allowed) {
        return { state: { deferred: null }, outcome: blockedOutcome(ctx.gate) }
    }
    return { state: { deferred: null }, outcome: 'send' }
}

/**
 * Called when a clue is sent by a human gm or by the AGM.
 * @param {RouterState} state
 * @param {'gm'|'agm'} by
 * @returns {{ state: RouterState, outcome: null|'answered_by_gm'|'answered_by_agm' }}
 */
export function onClueSent(state, by) {
    if (!state.deferred) return { state, outcome: null }
    return {
        state: { deferred: null },
        outcome: by === 'gm' ? 'answered_by_gm' : 'answered_by_agm',
    }
}

/**
 * Effectful wrapper: send one hint clue for a Hint_Request that the router decided to send.
 * Runs inside the per-instance serial queue, so the gate and gap checks and the `commitClue` update are
 * atomic with voice sends. Makes no model call (Requirements 7.8, 32.3).
 *
 * @param {Object} a
 * @param {{queue:Promise<any>}} a.engineState
 * @param {Object} a.view            mirrored instance view (state, paused, ...)
 * @param {Object} a.cfg             this instance's config
 * @param {Object} a.config          whole config (for `gesture.minGapSec`)
 * @param {boolean} a.synced
 * @param {import('../progress.js').Progress} a.progress
 * @param {Object} a.library
 * @param {Object<string,string>} [a.audioVersions]
 * @param {string[]} [a.puzzleOrder]
 * @param {{requestId:string, detected:number, atHead:number}} a.ev
 * @param {{sendClue:Function, sendAudioClue:Function}} a.sender
 * @param {Function} a.write         decision-log write, returns false when the row was not stored
 * @param {() => number} a.now
 * @param {string} a.instance
 * @param {string} a.sessionId
 * @param {'sent'|'deferred_sent'} [a.sentOutcome]
 * @param {Object} [a.audioContext]
 * @returns {Promise<{ outcome: string, sent: boolean }>}
 */
export function sendGestureClue(a) {
    const { engineState, view, cfg, config, synced, progress, ev, write, now, sessionId } = a
    return runSerial(engineState, async () => {
        const counts = { peopleDetected: ev.detected, peopleAtHead: ev.atHead }
        const request = { requestSource: 'gesture', requestId: ev.requestId }
        const finish = (outcome, sent) => {
            write({ kind: 'gesture_request', sessionId, ...counts, ...request, outcome })
            return { outcome, sent }
        }

        const gate = gateReason(view, cfg, synced)
        if (gate !== null) return finish(gate === 'paused' ? 'paused' : 'blocked', false)

        const last = progress.lastClueAtMs
        if (last !== null && last !== undefined && now() - last < gapFor('gesture', config)) {
            // A clue went out after the router decided. The caller keeps the request deferred.
            return { outcome: 'gap_not_elapsed', sent: false }
        }

        const puzzle = currentPuzzle(progress, a.puzzleOrder ?? Object.keys(cfg.puzzles ?? {}))
        const clue =
            puzzle === null
                ? null
                : selectClue({
                      library: a.library,
                      puzzleCfg: cfg.puzzles?.[puzzle],
                      audioVersions: a.audioVersions ?? cfg.audioVersions,
                      progress,
                      puzzle,
                  })
        if (!clue) return finish('no_clue_available', false)

        const isAudio = clue.kind === 'audioclue'
        // The row exists before the event leaves. If it cannot be written, nothing is sent.
        const logged = write({
            kind: 'action',
            sessionId,
            action: clue.kind,
            item: puzzle,
            text: clue.text,
            audioPath: isAudio ? clue.audioPath : undefined,
            reason: 'hint_request',
            ...request,
        })
        if (!logged) return { outcome: 'blocked', sent: false }
        try {
            let ok = isAudio ? a.sender.sendAudioClue(a.instance, clue.audioPath) : a.sender.sendClue(a.instance, clue.text)
            if (ok && typeof ok.then === 'function') ok = await ok
            if (ok === false) throw new Error('send_refused')
        } catch (err) {
            write({ kind: 'error', sessionId, reason: 'send_failed', item: puzzle, providerInfo: { error: err?.name ?? 'Error' } })
            return finish('blocked', false)
        }
        const t = now()
        commitClue(progress, clue, t)
        if (isAudio) {
            ;(progress.agmAudioSentAt ??= new Map()).set(clue.audioPath, t)
            try {
                a.audioContext?.onAudioClue?.(a.instance, clue.audioPath, t, 'agm')
            } catch {
                // audio bookkeeping never fails a send
            }
        }
        return finish(a.sentOutcome ?? 'sent', true)
    })
}
