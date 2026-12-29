/**
 * Decision engine and action gate.
 * Requirements 5.6, 6.1, 6.2, 7.1, 7.2, 7.6, 8.1 to 8.4, 9.1, 9.2, 11.1, 11.2, 15.2, 15.3, 18.6,
 * 20.7, 21.4, 22.2, 22.3, 22.5.
 *
 * One `evaluate` call is one evaluation for one instance. All side effects go through injected
 * ports (`sender`, `log`, `cloud`, `clock`, and optional `sessions`, `audioContext`, `redactor`,
 * `blur`), so the module is testable with fakes.
 *
 * The tick guard, clue selector, clue gap, pause gate and enablement gate never read the decision
 * mode (Requirement 22.3). Only input building does.
 */
import { randomUUID } from 'node:crypto'
import { tickGuard, stallThreshold, currentPuzzle, resetProgress, commitClue } from './progress.js'
import { selectClue } from './clueSelector.js'
import { selectInputs, buildRequest } from './selection.js'
import { planRegions, evidenceFromSpeech } from './region/regionSelector.js'
import { regionAvailability, imagePolicy as regionImagePolicy, planRegionStateRows } from './region/availability.js'
import { versionNumber } from './calibration/schema.js'

const DEFAULT_MODEL_TIMEOUT_MS = 30_000
// An `agm_audioclue` mirror event within this distance of the engine's own send is the same clue.
const OWN_AUDIO_MATCH_MS = 15_000

/**
 * Why the gate is closed, or null when it is open. Order: unsynced, disabled, not running, paused.
 * @param {{state?: string|null, paused?: boolean, agmEnabled?: boolean, enabled?: boolean}} view
 * @param {{enabled?: boolean}} cfgInstance
 * @param {boolean} synced
 * @returns {'unsynced'|'disabled'|'not_running'|'paused'|null}
 */
export function gateReason(view, cfgInstance, synced) {
    if (!synced) return 'unsynced'
    if (!cfgInstance?.enabled || view?.agmEnabled === false || view?.enabled === false) return 'disabled'
    if (view?.state !== 'running') return 'not_running'
    if (view?.paused) return 'paused'
    return null
}

/**
 * The single choke point for every send (Requirements 8.1, 8.2, 8.3, 11.1, 11.2).
 * True if and only if the AGM is synced, the instance is enabled, unpaused and running.
 */
export function mayAct(view, cfgInstance, synced) {
    return gateReason(view, cfgInstance, synced) === null
}

/** Minimum gap in ms that applies to a clue, by Request_Source (Requirements 7.6, 32.4). */
export function gapFor(source, cfg) {
    const sec = source === 'gesture' ? cfg?.gesture?.minGapSec : cfg?.minClueGapSec
    return (Number.isFinite(sec) ? sec : 0) * 1000
}

/** Per-instance memory the engine keeps between evaluations. */
export function createEngineState() {
    return { lastGate: null, queue: Promise.resolve() }
}

/**
 * Run `fn` after every earlier job of this instance has finished. The queue makes the clue-gap
 * check and update atomic across voice and gesture sends. A failing job never blocks later jobs.
 */
export function runSerial(engineState, fn) {
    const run = engineState.queue.then(fn, fn)
    engineState.queue = run.then(
        () => undefined,
        () => undefined
    )
    return run
}

/**
 * Fold mirror events into progress: human clues count for the clue gap and Hint_Stage tracking
 * (Requirement 8.4), AGM ticks are remembered, a return to `reset` clears progress.
 * @param {import('./progress.js').Progress} progress
 * @param {import('./stateMirror.js').MirrorEvent[]} events
 */
export function applyMirrorEvents(progress, events, ctx = {}) {
    const { instance, audioContext, onError, router } = ctx
    // A human clue answers a deferred gesture request (Requirements 32.9, 8.8). Never throws.
    // Audio side effects never throw out of the fold.
    const audio = (fn) => {
        try {
            fn()
        } catch (err) {
            try {
                onError?.(err)
            } catch {
                // reporting must never throw
            }
        }
    }
    const humanClue = () => audio(() => router?.onClueSent?.(instance, 'gm'))
    for (const ev of events ?? []) {
        switch (ev.type) {
            case 'state_changed':
                if (ev.to === 'reset') resetProgress(progress)
                // Every mirrored state change reaches the windows so the background window opens
                // and closes, and the change into `intro` opens the intro window (Req 26.4 to 26.8).
                audio(() => audioContext?.onStateChange?.(instance, ev.from, ev.to, ev.atMs))
                if (ev.to === 'intro') audio(() => audioContext?.onIntroStart?.(instance, ev.atMs))
                break
            case 'agm_audioclue': {
                // The AGM's own audio clue, seen through `last_actions`: use the server time `t`.
                const path = typeof ev.path === 'string' ? ev.path : ev.text
                const at = Number.isFinite(ev.t) ? ev.t : ev.atMs
                progress.lastClueAtMs = Math.max(progress.lastClueAtMs ?? 0, ev.atMs)
                if (typeof path !== 'string') break
                progress.sentAudio.add(path)
                // The engine recorded this send when it left. Do not record it a second time.
                const own = progress.agmAudioSentAt?.get(path)
                if (own !== undefined && Math.abs(own - at) <= OWN_AUDIO_MATCH_MS) break
                audio(() => audioContext?.onAudioClue?.(instance, path, at, 'agm'))
                break
            }
            case 'human_audioclue': {
                const path = typeof ev.path === 'string' ? ev.path : ev.text
                if (typeof path === 'string') progress.sentAudio.add(path)
                progress.lastClueAtMs = Math.max(progress.lastClueAtMs ?? 0, ev.atMs)
                if (typeof path === 'string') {
                    const at = Number.isFinite(ev.t) ? ev.t : ev.atMs
                    audio(() => audioContext?.onAudioClue?.(instance, path, at, 'human'))
                }
                humanClue()
                break
            }
            case 'tick_on':
                progress.ticked.add(ev.item)
                progress.lastTickAtMs = ev.atMs
                if (ev.byAgm) progress.ticksByAgm.add(ev.item)
                break
            case 'tick_off':
                progress.ticked.delete(ev.item)
                if (ev.byAgm) progress.reversed.add(ev.item)
                break
            case 'human_clue':
                if (typeof ev.text === 'string') progress.sentTexts.add(ev.text)
                progress.lastClueAtMs = Math.max(progress.lastClueAtMs ?? 0, ev.atMs)
                humanClue()
                break
            default:
        }
    }
}

function nowFn(clock) {
    if (typeof clock === 'function') return clock
    if (clock && typeof clock.now === 'function') return () => clock.now()
    return () => Date.now()
}

function isBlocked(err) {
    return err?.name === 'BlockedRequestError'
}

function checkAssessment(a, configured) {
    if (
        !a ||
        typeof a !== 'object' ||
        !Array.isArray(a.completed) ||
        !a.completed.every((x) => typeof x === 'string') ||
        typeof a.askedForHelp !== 'boolean' ||
        typeof a.rationale !== 'string'
    ) {
        throw new Error('invalid model result')
    }
    return {
        completed: [...new Set(a.completed)].filter((x) => configured.has(x)),
        askedForHelp: a.askedForHelp,
        rationale: a.rationale,
    }
}

async function callWithTimeout(provider, request, timeoutMs) {
    const controller = new AbortController()
    let timer
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort()
            reject(new Error('model call timed out'))
        }, timeoutMs)
    })
    const call = Promise.resolve().then(() => provider.assess(request, { signal: controller.signal }))
    call.catch(() => {}) // a late rejection after the timeout must not go unhandled
    try {
        return await Promise.race([call, timeout])
    } finally {
        clearTimeout(timer)
    }
}

/**
 * Evaluate one instance once.
 *
 * @param {Object} ctx
 * @param {number} ctx.instance                 array index sent to the server
 * @param {Object} ctx.cfg                      InstanceConfig (enabled, puzzles, audioVersions, stallSeconds ...)
 * @param {Object} ctx.config                   AgmConfig (minClueGapSec, defaultStallSec, selection, mode, decisionMode ...)
 * @param {import('./stateMirror.js').InstanceView} ctx.view
 * @param {import('./progress.js').Progress} ctx.progress
 * @param {Object} ctx.library                  the game object from the `gm` callback
 * @param {boolean} ctx.synced
 * @param {ReturnType<createEngineState>} ctx.engineState
 * @param {Object<string,number>} [ctx.averages]
 * @param {string[]} [ctx.puzzleOrder]
 * @param {number} [ctx.runningSinceMs]         when the game started running, for the first stall
 * @param {Array|(() => Array)} [ctx.frames]
 * @param {{playerSpeech(fromMs:number,toMs:number):object[]}} [ctx.transcriptBuffer]
 * @param {Object} deps
 * @param {{sendClue:Function, sendAudioClue:Function, sendTick:Function}} deps.sender
 * @param {{write(entry:object):unknown}} deps.log
 * @param {{assess:Function}} deps.cloud        the model Provider (cloud or local)
 * @param {(() => number)|{now:()=>number}} deps.clock
 * @param {{current(i:number):string|null, onState?:Function}} [deps.sessions]
 * @param {{onAudioClue?:Function, hasRecentAudioClue?:Function, onStateChange?:Function, onIntroStart?:Function}} [deps.audioContext]
 *        per-instance port over `playbackWindows` and the echo guard. `hasRecentAudioClue` comes from the echo guard.
 * @param {{cfg:Object, calibration?:Object, validation?:Object, requiredItems?:string[]}} [ctx.region]
 *        effective RegionVisionConfig, the active Calibration, its validation result and the Tick_Items that need a Region
 * @param {boolean} [ctx.audioExclusion]        audio exclusion is enabled for the instance's game
 * @param {{redact(t:string):{text:string}}} [deps.redactor]
 * @param {Object} [deps.blur]
 * @param {{onTick?:(instance:number,nowMs:number)=>any, onClueSent?:(instance:number,by:'gm'|'agm')=>any}} [deps.router]
 *        gesture router hooks. `onTick` runs on every evaluation, `onClueSent` after each AGM clue.
 * @param {{analyser:{analyse:Function, reset?:Function}, cropBuilder?:{buildCrops:Function}, driftMonitor?:{check:Function, isDrifting:Function}}} [deps.region]
 *        Region_Vision parts. Left out in Text_Only_Mode (Requirement 22.8).
 * @param {(kind:string, instance:number, detail?:string) => void} [deps.notifyOperator]
 * @param {number} [deps.modelTimeoutMs]
 * @param {(err:Error, entry?:object) => void} [deps.onError]  called when a log write or send fails
 * @returns {Promise<{outcome:string, actions:{action:string, item?:string}[]}>}
 */
export async function evaluate(ctx, deps) {
    const { instance, cfg, config, view, progress, library, synced, engineState } = ctx
    const now = nowFn(deps.clock)
    const nowMs = now()
    const mode = config.mode ?? 'cloud'
    const decisionMode = config.decisionMode ?? 'vision'
    const visionEnabled = decisionMode === 'vision'
    // Whether audio exclusion is active for this instance's game, recorded on every row (Req 26.15).
    const audioExclusion = ctx.audioExclusion === true
    const actions = []

    const report = (err, entry) => {
        try {
            if (deps.onError) deps.onError(err, entry)
            else console.error(`AGM log or send failure (instance ${instance}): ${err?.name ?? 'Error'}`)
        } catch {
            // reporting must never throw out of the engine
        }
    }

    // Log writes never throw out of the engine. A failed write is reported and returns false.
    const write = (entry) => {
        try {
            deps.log.write({ instance, mode, visionEnabled, audioExclusion, ...entry })
            return true
        } catch (err) {
            report(err, entry)
            return false
        }
    }

    // Router hook: every engine tick, whatever the gate says. The gesture state is never read here,
    // so the tick guard, clue selector and gate are unaffected (Requirements 32.11, 33.7).
    try {
        const hooked = deps.router?.onTick?.(instance, nowMs)
        if (hooked && typeof hooked.then === 'function') hooked.catch((err) => report(err))
    } catch (err) {
        report(err)
    }

    // Step 1 and 2: gate exits. Logged only when the reason changes, with a null session id.
    const reason = gateReason(view, cfg, synced)
    if (reason === 'unsynced' || reason === 'disabled') {
        if (engineState.lastGate !== reason) {
            // Record the change only after a successful write, so a failed write is retried.
            if (write({ kind: reason, sessionId: null, reason })) engineState.lastGate = reason
        }
        return { outcome: reason, actions }
    }
    if (reason === 'not_running') {
        engineState.lastGate = null
        return { outcome: 'not_running', actions }
    }

    // From here on the instance is running, so every row needs a real session id (Requirement 18.6).
    let sessionId = null
    try {
        sessionId = deps.sessions?.current(instance) ?? null
        if (sessionId === null && deps.sessions?.onState) {
            deps.sessions.onState(instance, view.state, 'running') // idempotent: opens one when none is open
            sessionId = deps.sessions.current(instance) ?? null
        }
    } catch (err) {
        report(err)
    }
    if (sessionId === null) sessionId = ctx.sessionId ?? null
    if (sessionId === null) {
        // Without a session id a row cannot be written, so nothing may be sent.
        report(new Error('no open session for a running instance'))
        return { outcome: 'no_session', actions }
    }

    const noAction = (why, extra = {}) => {
        write({ kind: 'no_action', sessionId, reason: why, ...extra })
        return { outcome: why, actions }
    }

    const configured = new Set(Object.keys(library?.tickItems ?? {}))
    const rule = config.selection
    const speech = ctx.transcriptBuffer
        ? ctx.transcriptBuffer.playerSpeech(nowMs - rule.maxTranscriptSec * 1000, nowMs)
        : []

    const dropVisionTick = (c, outcome) => {
        // One region_tick row per item and session.
        const st = engineState.region
        if (!st || st.dropped.has(c.item)) return
        st.dropped.add(c.item)
        write({ kind: 'region_tick', sessionId, item: c.item, outcome, region: c.regionName, regionVersion: c.version })
    }

    // True when a confirmed vision tick-off may go on to the Action_Gate. Otherwise it is dropped
    // and logged once per item and session (Requirements 6.1, 6.2, 6.6, 8.5, 37.5, 37.6).
    const keepVisionTick = (c) => {
        if (!configured.has(c.item)) return false
        if (tickGuard(progress, configured, c.item)) return true
        dropVisionTick(c, progress.reversed.has(c.item) ? 'suppressed_reversed' : 'suppressed_ticked')
        return false
    }

    async function runRegionVision() {
        const rc = ctx.region
        const none = { active: false, crops: [], ticks: [], policy: null, cfg: null }
        if (!rc?.cfg) return none
        const rs = (engineState.region ??= {
            sessionId: null,
            lastFrameId: null,
            lastSpeechEndMs: 0,
            dropped: new Set(),
            written: new Set(),
        })
        if (rs.sessionId !== sessionId) {
            rs.sessionId = sessionId
            rs.lastFrameId = null
            rs.lastSpeechEndMs = 0
            rs.dropped.clear()
            rs.written.clear()
            deps.region?.analyser?.reset?.(instance)
        }
        const monitor = deps.region?.driftMonitor
        const availability = () =>
            regionAvailability({
                cfg: rc.cfg,
                decisionMode,
                calibration: rc.calibration,
                validation: rc.validation,
                requiredItems: rc.requiredItems,
                drifting: monitor?.isDrifting?.(instance) === true,
                nowMs,
            })
        const result = (avail, crops = [], ticks = []) => ({
            active: avail.active,
            crops,
            ticks,
            policy: regionImagePolicy(avail, rc.cfg),
            cfg: rc.cfg,
        })

        let avail = availability()
        const version = versionNumber(rc.calibration?.version) ?? null
        for (const row of planRegionStateRows({ avail, sessionId, written: rs.written })) {
            write({
                kind: 'region_state',
                sessionId,
                reasonCategory: row.state,
                reason: row.missing?.length ? row.missing.join(', ') : undefined,
                regionVersion: version,
            })
            if (row.alert) {
                try {
                    deps.notifyOperator?.('region_state', instance, row.state)
                } catch (err) {
                    report(err)
                }
            }
        }

        // Text_Only_Mode, no usable Calibration and the like: nothing runs. Drift still gets checked
        // so it can clear (Requirements 22.8, 38.1).
        if (!deps.region?.analyser || (!avail.active && avail.reason !== 'drift')) return result(avail)
        const frames = typeof ctx.frames === 'function' ? ctx.frames() : (ctx.frames ?? [])
        const frame = frames
            .filter((f) => f.capturedAtMs === undefined || f.capturedAtMs <= nowMs)
            .sort((a, b) => (b.capturedAtMs ?? 0) - (a.capturedAtMs ?? 0))[0]
        if (!frame || frame.id === rs.lastFrameId) return result(avail)
        rs.lastFrameId = frame.id

        const regions = rc.calibration.regions
        let analysis
        try {
            analysis = await deps.region.analyser.analyse({
                instance,
                frame,
                regions,
                cfg: rc.cfg,
                nowMs,
                driftCheck: (luma) => (monitor ? monitor.check(instance, luma).drifting === true : false),
            })
        } catch (err) {
            report(err)
            return result(avail)
        }
        avail = availability()
        // While Camera_Drift exists: no crops, no vision tick-off (Requirements 38.3, 38.7).
        if (analysis.suspended || !avail.active) return result(avail)

        const nameOf = new Map(regions.map((r) => [r.id, r.name ?? r.id]))
        for (const r of regions) {
            if (analysis.perRegion[r.id]?.prolongedOcclusion) {
                write({ kind: 'region_occlusion', sessionId, reasonCategory: 'prolonged', region: nameOf.get(r.id), regionVersion: version })
            }
        }

        const evidence = evidenceFromSpeech(cfg.puzzles, speech.map((s) => s.text))
        const { forward } = planRegions({ regions, perRegion: analysis.perRegion, evidence, suspended: false })
        let crops = []
        if (deps.region.cropBuilder && forward.length) {
            try {
                crops = await deps.region.cropBuilder.buildCrops(frame.bytes, forward, regions)
            } catch (err) {
                report(err)
            }
        }
        const reasonOf = new Map(forward.map((f) => [f.region, f.reason]))
        for (const crop of crops) {
            write({
                kind: 'region_forward',
                sessionId,
                reasonCategory: reasonOf.get(crop.region) ?? crop.reason,
                region: nameOf.get(crop.region) ?? crop.region,
                regionVersion: version,
                frameIds: [crop.id],
            })
        }

        const ticks = []
        for (const r of regions) {
            if (!analysis.perRegion[r.id]?.confirmed || typeof r.tickItem !== 'string') continue
            ticks.push({
                item: r.tickItem,
                regionId: r.id,
                regionName: nameOf.get(r.id),
                version,
                samples: rc.cfg.confirmationCount,
                cropIds: crops.filter((c) => c.region === r.id).map((c) => c.id),
            })
        }
        return result(avail, crops, ticks)
    }

    // Region_Vision. Runs while paused too, so the Operator can see what the AGM would have done.
    // It never touches voice, gesture, stall or model-assessed decisions (Requirement 38.7).
    const vision = await runRegionVision()
    const visionTicks = vision.ticks.filter((c) => keepVisionTick(c))

    if (reason === 'paused') {
        // Paused: no model call and no send. Capture and logging continue (Requirements 8.1, 8.7).
        for (const c of visionTicks) dropVisionTick(c, 'suppressed_gate')
        if (engineState.lastGate !== 'paused') {
            if (write({ kind: 'no_action', sessionId, reason: 'paused' })) engineState.lastGate = 'paused'
        }
        return { outcome: 'paused', actions }
    }
    engineState.lastGate = null

    const unticked = [...configured].filter((i) => !progress.ticked.has(i))
    if (unticked.length === 0) return noAction('all_items_ticked')

    // Step 3: build the request and call the model.
    const puzzleOrder = ctx.puzzleOrder ?? Object.keys(cfg.puzzles ?? {})
    const puzzle = currentPuzzle(progress, puzzleOrder)

    // With Region_Vision active, skip the model call when no crop was selected and no new player
    // speech arrived since the previous request (Requirements 5.8, 36.4).
    const regionState = engineState.region
    const newSpeech = speech.some((s) => (s.endMs ?? 0) > (regionState?.lastSpeechEndMs ?? 0))
    const skipModel = vision.active && vision.crops.length === 0 && !newSpeech
    const idleReason = skipModel ? 'no_region_change_or_speech' : null

    let request = null
    if (!skipModel) {
        try {
            const selection = selectInputs(ctx.frames ?? [], speech, rule, nowMs, decisionMode)
            request = await buildRequest({
                instance,
                gameName: library?.name ?? '',
                tickItems: unticked,
                tickState: Object.fromEntries([...configured].map((i) => [i, progress.ticked.has(i)])),
                selection,
                decisionMode,
                redactor: deps.redactor,
                redactionEnabled: config.redaction?.enabled !== false,
                faceBlur: config.faceBlur === true,
                blur: deps.blur,
                recentAudioClue: deps.audioContext?.hasRecentAudioClue?.(instance, nowMs) ?? false,
                untrustedDelimiter: `AGM-${randomUUID()}`,
                stuckPuzzle: puzzle,
                ...(vision.policy ? { regionCrops: vision.crops, imagePolicy: vision.policy } : {}),
            })
        } catch (err) {
            write({ kind: 'error', sessionId, reason: 'request_build_failed', providerInfo: { error: err?.name ?? 'Error' } })
            return { outcome: 'error', actions }
        }
        if (regionState) {
            for (const s of speech) regionState.lastSpeechEndMs = Math.max(regionState.lastSpeechEndMs, s.endMs ?? 0)
        }
    }
    const frameIds = request ? [...request.frames.map((f) => f.id), ...(request.regionCrops ?? []).map((c) => c.id)] : []
    const transcriptText = request?.transcript.length ? request.transcript.map((t) => t.text).join('\n') : null

    const timeoutMs =
        deps.modelTimeoutMs ??
        (mode === 'local' ? config.localModel?.timeoutMs : config.cloudModel?.timeoutMs) ??
        DEFAULT_MODEL_TIMEOUT_MS

    const base = { sessionId, frameIds, transcript: transcriptText, rationale: idleReason ?? '' }

    // Send one event through the gate. Re-checks the gate inside the queue, logs before sending.
    const send = (spec) =>
        runSerial(engineState, async () => {
            const gate = gateReason(view, cfg, synced)
            if (gate !== null) {
                write({ kind: 'no_action', sessionId, reason: gate, item: spec.item ?? null })
                spec.onBlocked?.()
                return false
            }
            if (spec.action !== 'tickitem') {
                const last = progress.lastClueAtMs
                if (last !== null && now() - last < gapFor('voice', config)) {
                    write({ kind: 'no_action', sessionId, reason: 'clue_gap' })
                    return false
                }
            }
            // The row exists before the event leaves. If the row cannot be written, nothing is sent.
            spec.beforeAction?.()
            if (!write({ kind: 'action', ...base, ...spec.row })) return false
            let sent
            try {
                sent = spec.send()
                if (sent && typeof sent.then === 'function') sent = await sent
            } catch (err) {
                write({ kind: 'error', sessionId, reason: 'send_failed', item: spec.item ?? null, providerInfo: { error: err?.name ?? 'Error' } })
                return false
            }
            if (sent === false) {
                write({ kind: 'error', sessionId, reason: 'send_refused', item: spec.item ?? null })
                return false
            }
            actions.push({ action: spec.action, item: spec.item })
            spec.after()
            return true
        })

    // Step 4: ticks. Model-assessed items and confirmed vision tick-offs share the tick guard and
    // the Action_Gate. With `requireModelConfirmation` a vision tick-off also needs the model to
    // list the item (Requirements 6.1, 6.2, 37.5, 37.6).
    const requireModel = vision.cfg?.requireModelConfirmation === true
    const emitTicks = async (completed) => {
        const modelSet = new Set(completed)
        const byItem = new Map(visionTicks.map((c) => [c.item, c]))
        const items = [...completed]
        if (!requireModel) for (const c of visionTicks) if (!modelSet.has(c.item)) items.push(c.item)
        for (const item of items) {
            const c = byItem.get(item)
            if (!tickGuard(progress, configured, item)) {
                if (c && !modelSet.has(item)) keepVisionTick(c) // ticked or reversed since the check above
                continue
            }
            const row = { action: 'tickitem', item }
            if (c) {
                row.region = c.regionName
                row.regionVersion = c.version
                if (!modelSet.has(item)) {
                    row.rationale = `vision tick-off: ${c.regionName}, ${c.samples} samples`
                    if (c.cropIds.length) row.frameIds = c.cropIds
                }
            }
            await send({
                action: 'tickitem',
                item,
                row,
                onBlocked: c ? () => dropVisionTick(c, 'suppressed_gate') : undefined,
                beforeAction: c
                    ? () => write({ kind: 'region_tick', sessionId, item, outcome: 'confirmed', region: c.regionName, regionVersion: c.version })
                    : undefined,
                send: () => deps.sender.sendTick(instance, item, true),
                after: () => {
                    progress.ticked.add(item)
                    progress.ticksByAgm.add(item)
                    progress.lastTickAtMs = now()
                },
            })
        }
    }

    let assessment
    if (skipModel) {
        assessment = { completed: [], askedForHelp: false, rationale: idleReason }
    } else {
        try {
            assessment = checkAssessment(await callWithTimeout(deps.cloud, request, timeoutMs), configured)
        } catch (err) {
            const kind = isBlocked(err) ? 'blocked_request' : mode === 'cloud' ? 'cloud_failure' : 'model_failure'
            const detail = isBlocked(err) ? `host=${err.host} cause=${err.cause}` : `${err?.name ?? 'Error'}: ${err?.message ?? ''}`
            write({ kind, sessionId, reason: detail, frameIds, transcript: transcriptText })
            // A confirmed vision tick-off needs no model call unless the config says otherwise.
            await emitTicks([])
            return { outcome: kind, actions }
        }
    }
    base.rationale = assessment.rationale
    await emitTicks(assessment.completed)

    // Step 5: is a clue due?
    const stillOpen = [...configured].filter((i) => !progress.ticked.has(i))
    const target = currentPuzzle(progress, puzzleOrder.filter((p) => configured.has(p)))
    if (stillOpen.length === 0 || target === null) {
        return actions.length ? { outcome: 'action', actions } : noAction('all_items_ticked', { rationale: assessment.rationale })
    }
    const stallSec = stallThreshold(ctx.averages ?? {}, target, config.defaultStallSec, {
        puzzleOrder,
        gameLengthSec: ctx.gameLengthSec,
        stallSeconds: cfg.puzzles?.[target]?.stallSeconds,
    })
    const since = progress.lastTickAtMs ?? ctx.runningSinceMs
    const stalled = since !== null && since !== undefined && now() - since >= stallSec * 1000
    // `askedForHelp` counts only when the request carries player speech (Requirement 24.12).
    const askedForHelp = assessment.askedForHelp && (request?.transcript.length ?? 0) > 0
    if (!stalled && !askedForHelp) {
        return actions.length ? { outcome: 'action', actions } : noAction(idleReason ?? 'no_clue_due', { frameIds, transcript: transcriptText, rationale: assessment.rationale })
    }

    // Step 6: choose and send a clue.
    const clue = selectClue({
        library,
        puzzleCfg: cfg.puzzles?.[target],
        audioVersions: cfg.audioVersions,
        progress,
        puzzle: target,
    })
    if (!clue) {
        return actions.length ? { outcome: 'action', actions } : noAction('no_clue_available', { frameIds, transcript: transcriptText, rationale: assessment.rationale })
    }
    const isAudio = clue.kind === 'audioclue'
    const sentOk = await send({
        action: clue.kind,
        item: target,
        row: {
            action: clue.kind,
            item: target,
            text: clue.text,
            audioPath: isAudio ? clue.audioPath : undefined,
            reason: stalled ? 'stalled' : 'asked_for_help',
            // Only a clue for a model `askedForHelp` is a voice request; stall clues stay null.
            requestSource: askedForHelp ? 'voice' : undefined,
        },
        send: () => (isAudio ? deps.sender.sendAudioClue(instance, clue.audioPath) : deps.sender.sendClue(instance, clue.text)),
        after: () => {
            const t = now()
            commitClue(progress, clue, t)
            if (isAudio) {
                ;(progress.agmAudioSentAt ??= new Map()).set(clue.audioPath, t)
                try {
                    deps.audioContext?.onAudioClue?.(instance, clue.audioPath, t, 'agm')
                } catch (err) {
                    report(err)
                }
            }
            try {
                deps.router?.onClueSent?.(instance, 'agm')
            } catch (err) {
                report(err)
            }
        },
    })
    if (!sentOk && actions.length === 0) return { outcome: 'not_sent', actions }
    return { outcome: actions.length ? 'action' : 'not_sent', actions }
}
