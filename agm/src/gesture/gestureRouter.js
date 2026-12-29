/**
 * Per-instance glue from recognised gestures to clues (Requirements 30.7, 30.9, 32.1 to 32.10, 33.7).
 *
 * Holds the gesture machine state and the Hint_Request router state for each instance and wires:
 * `onSample` (gesture controller) -> `stepGesture` -> `onGesture` -> `sendGestureClue`,
 * `onTick` (engine, every evaluation) -> deferred request, and `onClueSent` (human or AGM clue).
 * It makes no model call and keeps no frame or keypoint: it receives two integers per frame.
 */
import { randomUUID } from 'node:crypto'
import {
    stepGesture,
    initialGestureState,
    resolveExpectedTeamSize,
} from './gestureMachine.js'
import {
    initialRouterState,
    onGesture,
    onTick as routerOnTick,
    onClueSent as routerOnClueSent,
    sendGestureClue,
} from './hintRouter.js'
import { gateReason, gapFor } from '../decisionEngine.js'

/**
 * @typedef {Object} GestureContext
 * @property {Object} cfg           instance config
 * @property {Object} config        whole config with `gesture` set to the instance's effective gesture settings
 * @property {Object} view          mirrored instance view
 * @property {Object} progress
 * @property {Object} library
 * @property {boolean} synced
 * @property {Object} engineState
 * @property {{sendClue:Function, sendAudioClue:Function}} sender
 * @property {Object} [audioContext]
 * @property {number} instance      array index used on the wire
 * @property {string|null} sessionId
 * @property {number} [gameExpectedTeamSize]
 *
 * @param {Object} o
 * @param {(instance: number) => GestureContext|null} o.getContext  null when gestures are off for the instance
 * @param {(instance: number, entry: object) => boolean} o.write     Decision_Log write, false when not stored
 * @param {{get: (instance: number) => number|null}} [o.bookings]
 * @param {() => number} [o.clock]
 * @param {() => string} [o.newId]
 * @param {{error?: Function}} [o.logger]
 */
export function createGestureRouter({
    getContext,
    write,
    bookings,
    clock = Date.now,
    newId = randomUUID,
    logger = console,
}) {
    const states = new Map()
    const stateOf = (instance) => {
        let st = states.get(instance)
        if (!st) {
            st = { machine: initialGestureState, router: initialRouterState }
            states.set(instance, st)
        }
        return st
    }
    const gateOf = (c) => {
        const reason = gateReason(c.view, c.cfg, c.synced)
        return { allowed: reason === null, reason: reason ?? 'ok' }
    }
    const routeCtx = (c, nowMs) => ({
        nowMs,
        lastClueAtMs: c.progress.lastClueAtMs ?? null,
        gapMs: gapFor('gesture', c.config),
        expiryMs: (c.config.gesture.deferralExpirySec ?? 0) * 1000,
        gate: gateOf(c),
    })
    const row = (instance, c, outcome, ev) =>
        write(instance, {
            kind: 'gesture_request',
            sessionId: c.sessionId,
            peopleDetected: ev.detected,
            peopleAtHead: ev.atHead,
            requestSource: 'gesture',
            requestId: ev.requestId,
            outcome,
        })

    async function dispatch(instance, c, ev, sentOutcome, deferredFrom) {
        const result = await sendGestureClue({
            engineState: c.engineState,
            view: c.view,
            cfg: c.cfg,
            config: c.config,
            synced: c.synced,
            progress: c.progress,
            library: c.library,
            ev,
            sender: c.sender,
            write: (entry) => write(instance, entry),
            now: clock,
            instance,
            sessionId: c.sessionId,
            sentOutcome,
            audioContext: c.audioContext,
        })
        if (result.outcome !== 'gap_not_elapsed') return result
        // A clue went out after the router decided: keep the request deferred (Requirement 32.5).
        const st = stateOf(instance)
        if (st.router.deferred) return result
        const nowMs = clock()
        const created = deferredFrom?.createdAtMs ?? nowMs
        const expires =
            deferredFrom?.expiresAtMs ??
            nowMs + (c.config.gesture.deferralExpirySec ?? 0) * 1000
        st.router = {
            deferred: {
                requestId: ev.requestId,
                createdAtMs: created,
                expiresAtMs: expires,
                detected: ev.detected,
                atHead: ev.atHead,
            },
        }
        if (!deferredFrom) row(instance, c, 'deferred', ev)
        return result
    }

    function guard(fn) {
        return Promise.resolve()
            .then(fn)
            .catch((err) =>
                logger.error?.(`gesture router failed: ${err?.name ?? 'Error'}`)
            )
    }

    return {
        /** Gesture controller `onSample`: two integers and an arrival time. */
        onSample(instance, sample) {
            return guard(async () => {
                const c = getContext(instance)
                if (!c) return
                const st = stateOf(instance)
                let booking = null
                try {
                    booking = bookings?.get(instance) ?? null
                } catch {
                    booking = null
                }
                const expectedTeamSize = resolveExpectedTeamSize({
                    booking,
                    game: c.gameExpectedTeamSize,
                    instance: c.config.gesture.expectedTeamSize,
                })
                const step = stepGesture(
                    st.machine,
                    {
                        tMs: sample.arrivedMs,
                        detected: sample.detected,
                        atHead: sample.atHead,
                        expectedTeamSize,
                    },
                    c.config.gesture
                )
                st.machine = step.state
                if (!step.recognised) return
                // Without an open session no row can be written, so nothing may be sent.
                if (c.sessionId === null || c.sessionId === undefined) return
                const ev = {
                    requestId: newId(),
                    detected: step.recognised.detected,
                    atHead: step.recognised.atHead,
                }
                const r = onGesture(st.router, ev, routeCtx(c, clock()))
                st.router = r.state
                if (r.outcome === 'send')
                    await dispatch(instance, c, ev, 'sent', null)
                else row(instance, c, r.outcome, ev)
            })
        },

        /** Engine `onTick`: sends or expires the Deferred_Request. */
        onTick(instance, nowMs) {
            const st = states.get(instance)
            const d = st?.router.deferred
            if (!d) return undefined
            return guard(async () => {
                const c = getContext(instance)
                if (!c || c.sessionId === null || c.sessionId === undefined)
                    return
                const r = routerOnTick(st.router, routeCtx(c, nowMs))
                st.router = r.state
                const ev = {
                    requestId: d.requestId,
                    detected: d.detected,
                    atHead: d.atHead,
                }
                if (r.outcome === 'send')
                    await dispatch(instance, c, ev, 'deferred_sent', d)
                else if (r.outcome) row(instance, c, r.outcome, ev)
            })
        },

        /** Engine and mirror `onClueSent`: a clue from a human gm or from the AGM answers the request. */
        onClueSent(instance, by) {
            const st = states.get(instance)
            const d = st?.router.deferred
            if (!d) return undefined
            const r = routerOnClueSent(st.router, by)
            st.router = r.state
            if (!r.outcome) return undefined
            return guard(async () => {
                const c = getContext(instance)
                if (!c || c.sessionId === null || c.sessionId === undefined)
                    return
                row(instance, c, r.outcome, {
                    requestId: d.requestId,
                    detected: d.detected,
                    atHead: d.atHead,
                })
            })
        },

        /** Forget an instance's recognition and deferral state, for example when its session closes. */
        reset(instance) {
            states.delete(instance)
        },
    }
}
