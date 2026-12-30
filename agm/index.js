// AGM entry point: `npm run agm` runs `node agm/index.js`.
// This file only wires modules together. It does not import the Copperfield server (`index.js`)
// and never opens `config/copperfield.db`.
import { mkdirSync, readFileSync } from 'node:fs'
import { promises as dnsPromises } from 'node:dns'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'

import { loadConfigFromDisk, ConfigError } from './src/config.js'
import { validateStartup, resolveAllowlist } from './src/startupValidation.js'
import { registry } from './src/providers/registry.js'
import { createProvider, validatePoseKind } from './src/providers/index.js'
import { createGuardedTransport } from './src/localHostGuard.js'
import { createDecisionLog, NULL_SESSION_KINDS } from './src/decisionLog.js'
import { createFrameStore } from './src/frameStore.js'
import { createSessionManager } from './src/sessions.js'
import { createErasure } from './src/erasure.js'
import { createRedactor, createTranscriptBuffer } from './src/redactor.js'
import { createSocketClient } from './src/socketClient.js'
import { createInstanceView, applyStatus } from './src/stateMirror.js'
import { createProgress } from './src/progress.js'
import { validateOverlay } from './src/clueSelector.js'
import { createFrameSampler } from './src/frameSampler.js'
import { createTiledCapture } from './src/tiledCapture.js'
import { createLatestFrameHolder } from './src/latestFrameHolder.js'
import {
    createEngineState,
    evaluate,
    applyMirrorEvents,
} from './src/decisionEngine.js'
import {
    createLocalFaceBlurProvider,
    applyBlurWithSharp,
} from './src/selection.js'
import { dbPathFor, projectRoot } from './src/cliCommon.js'
import { createCheckpointStore } from './src/ingest/checkpointStore.js'
import { createClockOffset } from './src/ingest/clockOffset.js'
import { createDecisionWindows } from './src/ingest/decisionWindows.js'
import { createNotifyOperator } from './src/ingest/notifyOperator.js'
import { createStalenessMonitor } from './src/ingest/staleness.js'
import { readOnlyFs } from './src/ingest/readOnlyFs.js'
import { createPlaybackWindows } from './src/audio/playbackWindows.js'
import { createTrackMatcher } from './src/audio/trackMatcher.js'
import { createEchoGuard } from './src/audio/echo.js'
import { createSegmentPipeline } from './src/audio/segmentPipeline.js'
import { createGestureController } from './src/gesture/gestureController.js'
import { createGestureFrameSource } from './src/gesture/frameSource.js'
import { createPoseWorker } from './src/gesture/poseWorker.js'
import { createBookings } from './src/gesture/bookings.js'
import { createGestureRouter } from './src/gesture/gestureRouter.js'
import {
    withFrameSize,
    createNormalisedPersonBoxes,
} from './src/gesture/poseFrames.js'
import { createCalibrationStore } from './src/calibration/store.js'
import { createCalibrationLoader } from './src/calibration/loader.js'
import { createCalibrationServer } from './src/calibration/server.js'
import { loadOperators } from './src/calibration/operators.js'
import { versionNumber } from './src/calibration/schema.js'
import { createImaging } from './src/region/imaging.js'
import { createRegionAnalyser } from './src/region/analyser.js'
import { createCropBuilder } from './src/region/cropBuilder.js'
import { createDriftMonitor } from './src/region/drift.js'

/** Exit code for a configuration the AGM refuses to run with (EX_CONFIG). */
export const EXIT_CONFIG = 78
export const SWEEP_INTERVAL_MS = 60_000

const DAY_MS = 86_400_000
const SHUTDOWN_WAIT_MS = 5_000

/** Thrown by `start` when the AGM must not run. `exitCode` is the process exit code. */
export class StartupRefusal extends Error {
    constructor(issues, exitCode = EXIT_CONFIG) {
        super('AGM startup refused')
        this.name = 'StartupRefusal'
        this.issues = issues
        this.exitCode = exitCode
    }
}

/**
 * Log port shared by every module. It fills in the session id from the instance when a caller
 * (the transcriber, the redacting buffer) did not give one, and skips kinds that need a session
 * id when none is open, instead of throwing. A skipped entry is reported on stderr with the kind
 * only, never with text. It also keeps cited frames for as long as the entry is kept (9.5).
 *
 * @param {{ decisionLog: {write: Function}, sessions: {current: Function},
 *           frameStore?: {extendRetention: Function, markSentToModel: Function},
 *           logRetentionDays: number, clock?: () => number, stderr?: (line: string) => void }} deps
 */
export function createLogAdapter({
    decisionLog,
    sessions,
    frameStore,
    logRetentionDays,
    clock = Date.now,
    stderr = () => {},
}) {
    return {
        /** @returns {number|null} the row id, or null when the entry was skipped */
        write(input) {
            const entry = { ...input }
            if (entry.reason == null && typeof entry.error === 'string')
                entry.reason = entry.error
            if (entry.sessionId === undefined) {
                entry.sessionId = Number.isInteger(entry.instance)
                    ? sessions.current(entry.instance)
                    : null
            }
            if (
                entry.sessionId === null &&
                !NULL_SESSION_KINDS.has(entry.kind)
            ) {
                stderr(
                    `AGM log entry skipped: '${entry.kind}' has no open session`
                )
                return null
            }
            const id = decisionLog.write(entry)
            if (
                frameStore &&
                Array.isArray(entry.frameIds) &&
                entry.frameIds.length > 0
            ) {
                try {
                    frameStore.extendRetention(
                        entry.frameIds,
                        clock() + logRetentionDays * DAY_MS
                    )
                    for (const frameId of entry.frameIds)
                        frameStore.markSentToModel(frameId)
                } catch {
                    stderr(
                        'AGM could not extend frame retention for a log entry'
                    )
                }
            }
            return id
        },
    }
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

/** Fields the engine and sampler need that loadConfig does not require. */
function checkRuntimeFields(config) {
    const out = []
    const bad = (field, text) =>
        out.push({
            code: 'config_missing',
            field,
            message: `${field}: ${text}`,
        })
    if (!(isNum(config.frameIntervalSec) && config.frameIntervalSec > 0))
        bad('frameIntervalSec', 'required, above 0')
    if (!(isNum(config.frameRetentionSec) && config.frameRetentionSec >= 0))
        bad('frameRetentionSec', 'required, a non-negative number')
    if (!(isNum(config.minClueGapSec) && config.minClueGapSec >= 0))
        bad('minClueGapSec', 'required, a non-negative number')
    if (!(isNum(config.defaultStallSec) && config.defaultStallSec > 0))
        bad('defaultStallSec', 'required, above 0')
    const s = config.selection
    if (!(isNum(s?.maxFrames) && s.maxFrames >= 0))
        bad('selection.maxFrames', 'required, a non-negative number')
    if (!(isNum(s?.maxTranscriptSec) && s.maxTranscriptSec > 0))
        bad('selection.maxTranscriptSec', 'required, above 0')
    if (!(isNum(s?.everyNthFrame) && s.everyNthFrame >= 1))
        bad('selection.everyNthFrame', 'required, at least 1')
    return out
}

function fallbackDays(config) {
    const good = (v) => isNum(v) && v >= 0
    const log = good(config.logRetentionDays) ? config.logRetentionDays : 30
    const transcript = good(config.transcriptRetentionDays)
        ? Math.min(config.transcriptRetentionDays, log)
        : Math.min(7, log)
    return { log, transcript }
}

function buildBlur(config, env, stderr) {
    if (config.faceBlur !== true) return undefined
    const command = env.AGM_FACE_DETECTOR_COMMAND
    if (!command) {
        stderr(
            'faceBlur is on but AGM_FACE_DETECTOR_COMMAND is not set: frames will be dropped, not sent unblurred'
        )
        return undefined
    }
    let args = []
    if (env.AGM_FACE_DETECTOR_ARGS) {
        try {
            args = JSON.parse(env.AGM_FACE_DETECTOR_ARGS)
            if (
                !Array.isArray(args) ||
                !args.every((a) => typeof a === 'string')
            )
                throw new Error('not a string array')
        } catch {
            stderr(
                'AGM_FACE_DETECTOR_ARGS must be a JSON array of strings: frames will be dropped'
            )
            return undefined
        }
    }
    return {
        provider: createLocalFaceBlurProvider({ command, args }),
        applyBlur: applyBlurWithSharp,
    }
}

/**
 * Start the AGM.
 * @param {Object} [options]
 * @param {Record<string,string|undefined>} [options.env]
 * @param {string} [options.configDir]   directory holding agm.json and secrets.json
 * @param {string} [options.dbPath]      default: AGM_DB or config/agm.db
 * @param {string} [options.framesDir]   default: AGM_FRAMES_DIR or config/agm-frames
 * @param {(line: string) => void} [options.stderr]
 * @param {Function} [options.ioFactory] socket.io-client `io`, for tests
 * @param {() => number} [options.clock]
 * @param {string} [options.calibrationDir] default: calibrationTool.dir under the project root
 * @returns {Promise<{ shutdown: () => Promise<void> }>}
 * @throws {StartupRefusal} when a fatal issue exists (exit code 78)
 */
export async function start(options = {}) {
    const env = options.env ?? process.env
    const clock = options.clock ?? Date.now
    const stderr =
        options.stderr ?? ((line) => process.stderr.write(line + '\n'))
    const dbPath = options.dbPath ?? dbPathFor({})
    const framesDir =
        options.framesDir ??
        env.AGM_FRAMES_DIR ??
        resolve(projectRoot(), 'config', 'agm-frames')

    // 1. Open agm.db
    mkdirSync(dirname(dbPath), { recursive: true })
    const db = new Database(dbPath)
    db.pragma('journal_mode = WAL')
    db.pragma('busy_timeout = 5000')

    try {
        return await run({ db, env, clock, stderr, framesDir, options })
    } catch (err) {
        try {
            db.close()
        } catch {
            // already closed
        }
        throw err
    }
}

async function run({ db, env, clock, stderr, framesDir, options }) {
    // 2. Strict config load
    let config
    try {
        config = options.configDir
            ? loadConfigFromDisk(env, options.configDir)
            : loadConfigFromDisk(env)
    } catch (err) {
        if (err instanceof ConfigError) {
            for (const issue of err.issues) stderr(`AGM refusal: ${issue}`)
            throw new StartupRefusal(
                err.issues.map((message) => ({
                    code: 'config',
                    field: message.split(':')[0],
                    message,
                }))
            )
        }
        throw err
    }

    // 3. Startup validation
    let resolved
    if (config.mode === 'local')
        resolved = await resolveAllowlist(
            config.localHostAllowlist,
            dnsPromises.lookup
        )
    const result = validateStartup(config, registry, new Date(clock()), {
        resolved,
    })
    const fatal = [...result.fatal, ...checkRuntimeFields(config)]

    const sessions = createSessionManager({ db, clock })
    const frameStore = createFrameStore({
        db,
        dir: framesDir,
        frameRetentionSec:
            isNum(config.frameRetentionSec) && config.frameRetentionSec >= 0
                ? config.frameRetentionSec
                : 0,
        decisionMode: config.decisionMode,
        clock,
    })
    const redactor = (() => {
        try {
            return createRedactor(config.redaction)
        } catch {
            return null // a bad pattern is already a fatal issue
        }
    })()
    const days = fallbackDays(config)
    const decisionLog = createDecisionLog({
        db,
        redactor: redactor ?? undefined,
        logRetentionDays: days.log,
        transcriptRetentionDays: days.transcript,
        mode: config.mode,
        decisionMode: config.decisionMode,
        secrets: Object.values(config.secrets),
        clock,
    })
    const log = createLogAdapter({
        decisionLog,
        sessions,
        frameStore,
        logRetentionDays: days.log,
        clock,
        stderr,
    })

    const refuse = (issue, instance = null) => {
        stderr(`AGM refusal: ${issue.message}`)
        try {
            log.write({
                kind: 'refusal',
                sessionId: null,
                instance,
                reason: issue.message,
                providerInfo: { code: issue.code, field: issue.field },
            })
        } catch {
            stderr('AGM could not write a refusal row')
        }
    }

    for (const issue of fatal) refuse(issue)
    for (const issue of result.droppedEntries) refuse(issue)
    for (const issues of result.gameIssues.values())
        for (const issue of issues) refuse(issue)
    // Instances with governance, transcript or game refusals are disabled; the rest continue.
    const refused = new Set(result.instanceRefusals.keys())
    for (const issues of result.instanceRefusals.values())
        for (const issue of issues) refuse(issue)
    // Gesture, Region_Vision and Calibration_Tool refusals are not fatal: the instance and its voice
    // requests stay enabled, and only the named feature stays off (Requirements 29 to 40).
    for (const issues of result.gestureRefusals.values())
        for (const issue of issues) refuse(issue)
    for (const issues of result.regionRefusals.values())
        for (const issue of issues) refuse(issue)
    for (const issue of result.calibrationToolRefusals) refuse(issue)
    if (fatal.length > 0) throw new StartupRefusal(fatal)

    // Effective instance list. The socket client reads this live, so a disabled instance never
    // holds back synchronisation.
    const instances = config.instances.map((inst) => ({
        ...inst,
        enabled: inst.enabled && !refused.has(inst.instanceId),
    }))
    const runtimeConfig = { ...config, instances }

    // 4. Providers
    const kind =
        config.mode === 'local'
            ? (config.localModel?.kind ?? 'local-openai-compatible')
            : (config.cloudModel?.kind ?? 'cloud-openai-compatible')
    let model
    let endpointHost = null
    try {
        if (config.mode === 'local') {
            const lm = config.localModel
            endpointHost = new URL(lm.endpoint).hostname
            const apiKey = config.secrets.localModelApiKey
            model = createProvider(
                'model',
                {
                    kind,
                    options: {
                        endpoint: lm.endpoint,
                        model: lm.model,
                        ...(lm.timeoutMs !== undefined
                            ? { timeoutMs: lm.timeoutMs }
                            : {}),
                        ...(apiKey ? { apiKey } : {}),
                        allowlist: config.localHostAllowlist ?? [],
                    },
                },
                {
                    transport: createGuardedTransport({
                        allowlist: config.localHostAllowlist ?? [],
                    }),
                }
            )
        } else {
            const apiKey = config.secrets.cloudModelApiKey
            model = createProvider('model', {
                kind,
                options: {
                    ...(config.cloudModel?.options ?? {}),
                    ...(config.cloudModel?.timeoutMs !== undefined
                        ? { timeoutMs: config.cloudModel.timeoutMs }
                        : {}),
                    ...(apiKey ? { apiKey } : {}),
                },
            })
        }
    } catch (err) {
        const field = config.mode === 'local' ? 'localModel' : 'cloudModel'
        const issue = {
            code: 'provider',
            field,
            message: `${field}: ${err.message}`,
        }
        refuse(issue)
        throw new StartupRefusal([issue])
    }
    decisionLog.writeStartup({ providerKind: kind, endpointHost, ts: clock() })

    // 5. Services
    const buffers = new Map() // instance index -> transcript buffer
    // The erasure module takes one buffer, so give it one that purges every instance's buffer.
    const erasureBuffer = {
        purgeSession: (sessionId) =>
            [...buffers.values()].reduce(
                (n, b) => n + b.purgeSession(sessionId),
                0
            ),
    }
    const erasure = createErasure({
        db,
        frameStore,
        transcriptBuffer: erasureBuffer,
        framesDir,
        clock,
    })
    const retryErasures = () => {
        try {
            erasure.retryOpenErasures()
        } catch (err) {
            stderr(`AGM erasure retry failed: ${err?.name ?? 'Error'}`)
        }
    }
    retryErasures() // 6. at startup

    // Shared-folder ingestion services. `shared` is only used for instances with a transcript mapping.
    const shared = config.sharedTranscripts
    const notifyOperator = createNotifyOperator({
        decisionLog: log,
        sessions,
        webhookUrl: config.alertWebhookUrl,
        logger: {
            error: (msg) => stderr(`AGM ${msg}`),
            warn: (msg) => stderr(`AGM warning: ${msg}`),
        },
        clock,
    })
    const hasMappedInstance = instances.some((i) => i.enabled && i.transcript)
    const checkpointStore =
        shared && hasMappedInstance
            ? createCheckpointStore({ db, clock })
            : null
    const lastActionStmt = db.prepare(
        "SELECT MAX(ts) AS ts FROM decisions WHERE instance = ? AND session_id = ? AND kind = 'action'"
    )
    /** Time of the last AGM action in the instance's open session, from the Decision_Log (Requirement 24.16). */
    const lastActionMs = (index) => {
        const sessionId = sessions.current(index)
        if (sessionId === null || sessionId === undefined) return null
        try {
            const ms = Date.parse(lastActionStmt.get(index, sessionId)?.ts)
            return Number.isFinite(ms) ? ms : null
        } catch {
            return null
        }
    }
    /** @type {ReturnType<typeof createStalenessMonitor>|null} */
    let staleness = null

    const textOnly = config.decisionMode === 'text-only'
    const holder =
        textOnly && config.textOnly?.frameCapture === 'view-only'
            ? createLatestFrameHolder({
                  port: config.operatorViewPort,
                  log: (msg) => stderr(msg),
              })
            : null
    if (holder) await holder.start()
    const blur = buildBlur(config, env, stderr)

    // Gestures, Region_Vision and the Calibration_Tool (Requirements 29 to 40).
    const effectiveGesture = result.effectiveGesture
    const effectiveRegion = result.effectiveRegionVision
    const anyRegionActive =
        !textOnly &&
        [...effectiveRegion.values()].some((r) => r.enabled === true)
    const toolConfig = config.calibrationTool
    const toolWanted =
        toolConfig?.enabled === true &&
        result.calibrationToolRefusals.length === 0
    const bookings = createBookings({ db, clock })
    const calibrationDir =
        options.calibrationDir ??
        resolve(projectRoot(), toolConfig?.dir ?? 'config/agm-calibrations')
    const calibrationStore =
        anyRegionActive || toolWanted
            ? createCalibrationStore({ dir: calibrationDir, clock })
            : null
    const calibrationLoader = calibrationStore
        ? createCalibrationLoader({ store: calibrationStore, clock })
        : null
    // One local pose worker for person boxes (occlusion and reference capture). It is created on
    // first use and only when a local Pose_Estimator is configured; without it the colour signal applies.
    const poseSpec = config.gesture?.poseEstimator
    const poseUsable =
        Boolean(poseSpec?.kind) && validatePoseKind(poseSpec.kind).length === 0
    let regionPose = null
    const getRegionPose = () => {
        if (!poseUsable || stopping) return null
        if (!regionPose) {
            try {
                regionPose = withFrameSize(
                    createPoseWorker({ poseEstimator: poseSpec })
                )
            } catch {
                return null
            }
        }
        return regionPose
    }
    const personBoxes = createNormalisedPersonBoxes(getRegionPose)
    let gestureController = null
    let calibrationServer = null

    const recentFrames = db.prepare(
        "SELECT frame_id, created_at FROM frames WHERE session_id = ? AND instance = ? AND kind = 'frame' ORDER BY created_at DESC LIMIT ?"
    )
    const loadFrames = (index) => {
        const sessionId = sessions.current(index)
        if (sessionId === null) return []
        const { maxFrames, everyNthFrame } = config.selection
        const rows = recentFrames.all(
            sessionId,
            index,
            Math.max(1, maxFrames * Math.max(1, Math.floor(everyNthFrame)))
        )
        const out = []
        for (const row of rows) {
            try {
                out.push({
                    id: row.frame_id,
                    mime: 'image/jpeg',
                    bytes: readFileSync(frameStore.path(row.frame_id)),
                    capturedAtMs: row.created_at,
                })
            } catch {
                // file already swept
            }
        }
        return out
    }

    // 7. Per-instance runtime, built once the server's instance list is known
    /** @type {Map<number, object>} array index -> runtime */
    const runtimes = new Map()
    let sampler = null
    let initialised = false
    let hasConnected = false
    let stopping = false

    const gameFor = (games, instanceId) =>
        games.find((g) => (g.instances ?? []).some((i) => i.id === instanceId))

    // Gesture requests: recognised gesture -> Hint_Request router -> library clue. No model call.
    const writeFor = (index, entry) => {
        const rt = runtimes.get(index)
        try {
            const id = log.write({
                instance: index,
                mode: config.mode ?? 'cloud',
                visionEnabled: config.decisionMode !== 'text-only',
                audioExclusion: rt?.audioCfg?.enabled === true,
                ...entry,
            })
            return id !== null && id !== undefined
        } catch (err) {
            stderr(`AGM log or send failure: ${err?.name ?? 'Error'}`)
            return false
        }
    }
    const gestureRouter = createGestureRouter({
        getContext(index) {
            const rt = runtimes.get(index)
            const gesture = rt
                ? effectiveGesture.get(rt.cfg.instanceId)
                : undefined
            if (!rt || gesture?.enabled !== true) return null
            return {
                cfg: rt.cfg,
                config: { ...config, gesture },
                view: rt.view,
                progress: rt.progress,
                library: rt.game,
                synced: client.isSynced(),
                engineState: rt.engineState,
                sender: client,
                audioContext: rt.audioContext,
                instance: index,
                sessionId: sessions.current(index) ?? null,
                gameExpectedTeamSize:
                    config.games?.[rt.cfg.gameKey]?.expectedTeamSize,
            }
        },
        write: writeFor,
        bookings,
        clock,
        logger: { error: (msg) => stderr(`AGM ${msg}`) },
    })

    /** Engine dependencies for one instance. Region parts exist only for an instance with Region_Vision on. */
    function depsFor(rt) {
        return {
            ...deps,
            ...(rt.audioContext ? { audioContext: rt.audioContext } : {}),
            router: gestureRouter,
            notifyOperator,
            ...(rt.regionDeps ? { region: rt.regionDeps } : {}),
        }
    }

    function writeRegionRows(rt, sessionId) {
        const categories = [...rt.regionStartupRows]
        const ctx = rt.regionCtx
        let reason
        let version = null
        if (rt.regionMode === 'active' && ctx.calibration) {
            version = versionNumber(ctx.calibration.version)
            if (ctx.validation?.ok === false) {
                categories.push('calibration_invalid')
                reason = (ctx.validation.errors ?? []).join('; ').slice(0, 300)
            } else {
                categories.push('calibration_loaded')
            }
        }
        for (const reasonCategory of categories) {
            try {
                log.write({
                    kind: 'region_state',
                    instance: rt.index,
                    sessionId,
                    reasonCategory,
                    ...(reasonCategory === 'calibration_invalid' && reason
                        ? { reason }
                        : {}),
                    regionVersion:
                        reasonCategory === 'calibration_loaded' ||
                        reasonCategory === 'calibration_invalid'
                            ? version
                            : null,
                })
            } catch {
                stderr('AGM could not write a region_state row')
            }
        }
    }

    /**
     * Validate the Calibration when the Game_Config arrives, when index.json names a new version,
     * and at each session open, and write the region_state rows for that (Requirements 34.6, 39.3, 39.4).
     */
    async function refreshRegion(rt) {
        if (rt.regionMode === 'off' || rt.regionBusy || stopping) return
        rt.regionBusy = true
        try {
            let changed = false
            if (rt.regionMode === 'active' && calibrationLoader) {
                const tickItems = Object.keys(rt.game?.tickItems ?? {})
                const key = `${calibrationLoader.peek(rt.regionCtx.cfg.calibration)}|${tickItems.join('\u0000')}`
                if (key !== rt.regionKey) {
                    const loaded = await calibrationLoader.load(
                        rt.regionCtx.cfg.calibration,
                        { tickItems, cfg: rt.regionCtx.cfg }
                    )
                    rt.regionKey = key
                    rt.regionCtx = {
                        ...rt.regionCtx,
                        calibration: loaded.calibration,
                        validation: loaded.validation,
                    }
                    rt.regionDriftPatch = loaded.driftPatch
                    changed = true
                }
            }
            const sessionId = sessions.current(rt.index) ?? null
            if (
                sessionId !== null &&
                (changed || rt.regionSession !== sessionId)
            ) {
                rt.regionSession = sessionId
                writeRegionRows(rt, sessionId)
            }
        } finally {
            rt.regionBusy = false
        }
    }

    function startTranscriber(rt) {
        const buffer = rt.buffer
        const instLog = {
            write: (entry) => log.write({ ...entry, instance: rt.index }),
        }
        // Both transcribers hand segments here. With a game audio configuration they go through the
        // segment pipeline (classify, echo guard, log rows, redact, buffer); otherwise straight to the buffer.
        // The pipeline is the only writer of `transcript_late`; the shared-folder provider writes none.
        const onSegment = (segment) => {
            const sessionId = sessions.current(rt.index)
            if (sessionId === null) return
            if (rt.pipeline) rt.pipeline.submit(segment)
            else buffer.add({ ...segment, class: 'player', sessionId })
        }
        let kindConfig
        let providerDeps
        if (rt.cfg.transcript) {
            if (!shared || !checkpointStore) return // refused at startup; nothing to start
            // The provider is created per instance, so its ports are bound to the array index.
            kindConfig = { kind: 'shared-folder', options: shared }
            providerDeps = {
                checkpointStore,
                decisionLog: instLog,
                sessions: { current: () => sessions.current(rt.index) },
                notifyOperator: (kindName, _id, detail) =>
                    notifyOperator(kindName, rt.index, detail),
                staleness: {
                    validSegment: () => staleness?.validSegment(rt.index),
                },
                clockOffset: rt.clockOffset,
                sessionStartMs: () => rt.sessionStartMs ?? undefined,
                lastActionMs: () => lastActionMs(rt.index),
                logger: { error: (msg) => stderr(`AGM ${msg}`) },
            }
        } else if (config.transcriber) {
            kindConfig = config.transcriber
            providerDeps = { log: instLog }
        } else {
            return
        }
        try {
            rt.transcriber = createProvider(
                'transcriber',
                kindConfig,
                providerDeps
            )
            void rt.transcriber
                .start(
                    {
                        instanceId: rt.cfg.instanceId,
                        audioUrl: rt.cfg.audioUrl,
                        rtspUrl: rt.cfg.rtspUrl,
                        transcript: rt.cfg.transcript,
                    },
                    onSegment
                )
                .catch((err) =>
                    stderr(
                        `AGM transcriber start failed (instance ${rt.cfg.instanceId}): ${err?.name ?? 'Error'}`
                    )
                )
        } catch (err) {
            stderr(
                `AGM transcriber could not be created (instance ${rt.cfg.instanceId}): ${err?.name ?? 'Error'}`
            )
        }
    }

    /** Gesture_Pipeline: runs only for instances with the switch on and no gesture refusal (Requirements 33.1, 22.9). */
    function startGestures(toStart) {
        const gestureConfigFor = (index) => {
            const rt = runtimes.get(index)
            const id = rt?.cfg.instanceId
            const gesture = effectiveGesture.get(id)
            return {
                switchOn:
                    gesture?.enabled === true &&
                    !result.gestureRefusals.has(id),
                instanceEnabled: rt?.cfg.enabled === true,
                refused: result.gestureRefusals.has(id),
                rtspUrl: rt?.cfg.rtspUrl,
                gesture,
            }
        }
        const managed = toStart
            .map((rt) => rt.index)
            .filter((index) => gestureConfigFor(index).switchOn)
        if (managed.length === 0) return
        // Without a 5 s sampler (text-only with frameCapture skip) the controller uses sourceTimeoutSec.
        const samplerRuns =
            !textOnly || config.textOnly?.frameCapture === 'view-only'
        gestureController = createGestureController({
            instances: managed,
            getConfig: gestureConfigFor,
            sampler: samplerRuns ? sampler : null,
            createWorker: (_index, cfg) =>
                withFrameSize(
                    createPoseWorker({
                        poseEstimator: cfg.gesture.poseEstimator,
                    })
                ),
            createSource: (_index, cfg, onFrame) =>
                createGestureFrameSource({
                    rtspUrl: cfg.rtspUrl,
                    frameRate: cfg.gesture.frameRate,
                    frameWidth: cfg.gesture.frameWidth,
                    onFrame,
                    logger: {
                        error: (msg) => stderr(`AGM ${msg}`),
                        warn: (msg) => stderr(`AGM warning: ${msg}`),
                    },
                }),
            log: (index, reasonCategory) =>
                log.write({
                    kind: 'gesture_state',
                    instance: index,
                    reasonCategory,
                }),
            onSample: (index, sample) =>
                void gestureRouter.onSample(index, sample),
            sessionId: (index) => sessions.current(index),
            clock,
            logger: { error: (msg) => stderr(`AGM ${msg}`) },
        })
    }

    /** Calibration_Tool: started only when its block is valid; a refusal never stops the AGM (Requirements 35.6, 35.7). */
    function startCalibrationTool() {
        if (!toolWanted || !calibrationStore) return
        const refuseTool = (message) => {
            refuse({
                code: 'calibration_tool',
                field: 'calibrationTool',
                message: `calibrationTool: ${message}`,
            })
        }
        let server
        try {
            const operatorsFile = resolve(
                projectRoot(),
                toolConfig.operatorsFile
            )
            const operators = loadOperators(operatorsFile)
            const driftFor = (index) =>
                runtimes.get(index)?.regionDeps?.driftMonitor
            server = createCalibrationServer({
                config: toolConfig,
                operators,
                store: calibrationStore,
                sampler: { captureOnce: (index) => sampler.captureOnce(index) },
                getInstanceInfo(index) {
                    const rt = runtimes.get(index)
                    if (!rt) return null
                    return {
                        game: rt.cfg.gameKey ?? rt.game?.name ?? 'game',
                        cameraId: rt.cfg.cameraId ?? 'default',
                        tickItems: Object.keys(rt.game?.tickItems ?? {}),
                    }
                },
                regionCfg: config.regionVision,
                personBoxes: poseUsable
                    ? (bytes) => personBoxes(bytes)
                    : undefined,
                driftMonitor: {
                    recalibrated: (index) =>
                        driftFor(index)?.recalibrated(index),
                    override: (index, operator) =>
                        driftFor(index)?.override(index, operator),
                },
                decisionLog: log,
                clock,
                logger: {
                    error: (msg) => stderr(`AGM ${msg}`),
                    warn: (msg) => stderr(`AGM warning: ${msg}`),
                },
            })
        } catch (err) {
            refuseTool(err?.message ?? 'could not be created')
            return
        }
        calibrationServer = server
        server.listen().catch((err) => {
            calibrationServer = null
            refuseTool(
                `could not listen (${err?.code ?? err?.name ?? 'error'})`
            )
        })
    }

    function initialise(games, indexMap) {
        const toStart = []
        for (const cfg of instances) {
            if (!cfg.enabled) continue
            const index = indexMap.get(cfg.instanceId)
            const game = gameFor(games, cfg.instanceId)
            const problems = []
            if (index === undefined || !game)
                problems.push(
                    `instances[${cfg.instanceId}]: not found in the server's games`
                )
            else
                problems.push(
                    ...validateOverlay(game, cfg).map(
                        (p) => `instances[${cfg.instanceId}].${p}`
                    )
                )
            if (problems.length > 0) {
                cfg.enabled = false
                for (const message of problems) {
                    stderr(`AGM refusal: ${message}`)
                    try {
                        log.write({
                            kind: 'refusal',
                            sessionId: null,
                            instance: index ?? null,
                            reason: message,
                        })
                    } catch {
                        stderr('AGM could not write a refusal row')
                    }
                }
                continue
            }
            const buffer = createTranscriptBuffer({
                redactor: redactor ?? createRedactor({ enabled: true }),
                log: {
                    write: (entry) => log.write({ ...entry, instance: index }),
                },
            })
            buffers.set(index, buffer)
            const instanceMeta = game.instances.find(
                (i) => i.id === cfg.instanceId
            )

            // Game audio modules (Requirements 25 to 28). Built when the game has a valid audio config.
            const audioBase = cfg.gameKey
                ? result.effectiveAudio.get(cfg.gameKey)
                : undefined
            const audioCfg = audioBase
                ? {
                      maxTranscriptAgeSec: shared?.maxTranscriptAgeSec,
                      ...audioBase,
                  }
                : undefined
            const mapped = !!(cfg.transcript && shared)
            const clockOffset = mapped
                ? createClockOffset({
                      fixedSec: cfg.transcript.clockOffsetSec,
                      samples: shared.clockSamples ?? 5,
                      writeLatencySec: shared.writeLatencySec ?? 0,
                      maxPlausibleOffsetSec:
                          shared.maxPlausibleOffsetSec ?? 3600,
                  })
                : undefined
            let windows = null
            let echo = null
            let pipeline = null
            let audioContext
            if (audioCfg) {
                windows = createPlaybackWindows({
                    cfg: audioCfg,
                    tracks: audioCfg.tracks,
                })
                const matcher = createTrackMatcher({
                    tracks: audioCfg.tracks,
                    trackMatch: audioCfg.trackMatch,
                })
                echo = createEchoGuard({
                    cfg: audioCfg,
                    library: game,
                    overlay: cfg,
                    tracks: audioCfg.tracks,
                })
                pipeline = createSegmentPipeline({
                    audioCfg,
                    windows,
                    matcher,
                    echo,
                    buffer,
                    redactor: redactor ?? createRedactor({ enabled: true }),
                    decisionLog: {
                        write: (entry) =>
                            log.write({ ...entry, instance: index }),
                    },
                    decisionWindows: mapped
                        ? createDecisionWindows({ settleSec: shared.settleSec })
                        : undefined,
                    clockOffset,
                    instance: index,
                    sessionId: () => sessions.current(index),
                    now: clock,
                    logger: {
                        error: (msg, name) =>
                            stderr(`AGM ${msg}${name ? ` (${name})` : ''}`),
                    },
                })
                // Per-instance port the engine and the mirror fold call (the instance argument is the array index).
                audioContext = {
                    onAudioClue: (_i, path, atMs, origin) => {
                        windows.onAudioClue(path, atMs, origin)
                        echo.onAudioClue(path, atMs, origin)
                    },
                    hasRecentAudioClue: (_i, nowMs) => echo.hasRecent(nowMs),
                    onStateChange: (_i, from, to, atMs) =>
                        windows.onStateChange(from, to, atMs),
                    onIntroStart: (_i, atMs) => windows.onIntroStart(atMs),
                }
            }
            // Region_Vision (Requirements 22.8, 39.3). Nothing is constructed in Text_Only_Mode.
            const regionBase = effectiveRegion.get(cfg.instanceId)
            const startupRows = result.regionStateRows
                .filter((r) => r.instanceId === cfg.instanceId)
                .map((r) => r.reason_category)
            const regionMode = textOnly
                ? startupRows.includes('text_only')
                    ? 'text_only'
                    : 'off'
                : regionBase?.enabled === true
                  ? 'active'
                  : 'off'
            const regionCfg = regionBase
                ? { ...regionBase, frameIntervalSec: config.frameIntervalSec }
                : undefined
            const requiredItems =
                config.games?.[cfg.gameKey]?.requiredRegionTickItems ?? []
            const rt = {
                regionMode,
                regionStartupRows: startupRows,
                regionCtx:
                    regionMode === 'active'
                        ? {
                              cfg: regionCfg,
                              calibration: null,
                              validation: null,
                              requiredItems,
                          }
                        : regionMode === 'text_only'
                          ? {
                                cfg: { ...regionCfg, enabled: true },
                                calibration: null,
                                validation: null,
                                requiredItems,
                            }
                          : undefined,
                regionDeps: undefined,
                regionKey: null,
                regionSession: null,
                regionBusy: false,
                regionDriftPatch: null,
                windows,
                echo,
                pipeline,
                audioCfg,
                audioContext,
                clockOffset,
                sessionStartMs: null,
                index,
                cfg,
                game,
                gameLengthSec: instanceMeta?.gameLength,
                view: createInstanceView(),
                progress: createProgress(),
                engineState: createEngineState(),
                buffer,
                transcriber: null,
                runningSinceMs: null,
                busy: false,
            }
            if (regionMode === 'active') {
                rt.regionDeps = {
                    analyser: createRegionAnalyser({
                        imaging: createImaging(),
                        personBoxes: (frame, decoded) =>
                            personBoxes(frame.bytes, {
                                width: decoded.fullW,
                                height: decoded.fullH,
                            }),
                    }),
                    cropBuilder: createCropBuilder({
                        maxCrops: regionCfg.maxCrops ?? 4,
                        faceBlur: config.faceBlur === true,
                        blur,
                        onFailure: (info) =>
                            stderr(
                                `AGM region crop dropped (instance ${index}, ${info.stage})`
                            ),
                    }),
                    driftMonitor: createDriftMonitor({
                        cfg: regionCfg,
                        decisionLog: log,
                        sessions,
                        notifyOperator,
                        getReference: () => rt.regionDriftPatch,
                        logger: { error: (msg) => stderr(`AGM ${msg}`) },
                        clock,
                    }),
                }
            }
            runtimes.set(index, rt)
            toStart.push(rt)
        }
        sampler = createFrameSampler({
            instances: toStart.map((rt) => ({
                instance: rt.index,
                rtspUrl: rt.cfg.rtspUrl,
                capture: Array.isArray(rt.cfg.cameras) && rt.cfg.cameras.length > 0
                    ? createTiledCapture({
                        cameras: rt.cfg.cameras,
                        tileWidth: rt.cfg.tileWidth,
                        tileHeight: rt.cfg.tileHeight,
                        logger: { warn: (msg) => stderr(msg) },
                    })
                    : undefined,
            })),
            frameIntervalSec: config.frameIntervalSec,
            decisionMode: config.decisionMode,
            frameCapture: config.textOnly?.frameCapture,
            sessions,
            frameStore,
            holder,
            decisionLog: log,
            webhookUrl: config.alertWebhookUrl,
            clock,
        })
        startGestures(toStart)
        startCalibrationTool()
        const logPaths = new Map()
        if (shared) {
            for (const rt of toStart)
                if (rt.cfg.transcript)
                    logPaths.set(
                        rt.index,
                        resolve(shared.folder, rt.cfg.transcript.log)
                    )
        }
        if (
            logPaths.size > 0 &&
            shared.stalenessSec > 0 &&
            shared.logRetentionDays > 0
        ) {
            staleness = createStalenessMonitor({
                stalenessSec: shared.stalenessSec,
                logRetentionDays: shared.logRetentionDays,
                notifyOperator,
                decisionLog: log,
                sessions,
                fs: readOnlyFs,
                logPaths,
                logger: { error: (msg) => stderr(`AGM ${msg}`) },
                clock,
            })
            staleness.start() // runs the Transcript_Log age check now and then hourly
        }
        for (const rt of toStart) startTranscriber(rt)
    }

    const client = createSocketClient({
        config: runtimeConfig,
        secret: config.secrets.agmSharedSecret,
        logger: {
            info: () => {},
            debug: () => {},
            warn: (msg, meta) =>
                stderr(
                    `AGM warning: ${msg}${meta?.message ? ` (${meta.message})` : ''}`
                ),
            error: (msg) => stderr(`AGM error: ${msg}`),
        },
        decisionLog: log,
        sessionIdFor: (index) => sessions.current(index),
        ...(options.ioFactory ? { ioFactory: options.ioFactory } : {}),
        onGames(games) {
            const indexMap = client.getIndexMap()
            if (!initialised) {
                initialised = true
                initialise(games, indexMap)
            } else {
                for (const rt of runtimes.values())
                    rt.game = gameFor(games, rt.cfg.instanceId) ?? rt.game
            }
        },
        onStatus(index, status) {
            const rt = runtimes.get(index)
            if (!rt) return false
            const nowMs = clock()
            const prev = rt.view.state
            const { state, events } = applyStatus(
                rt.view,
                status,
                nowMs,
                rt.progress
            )
            rt.view = state
            applyMirrorEvents(rt.progress, events, {
                instance: index,
                audioContext: rt.audioContext,
                router: gestureRouter,
                onError: (err) =>
                    stderr(
                        `AGM mirror audio hook failed: ${err?.name ?? 'Error'}`
                    ),
            })

            let closed = null
            try {
                closed = sessions.onState(index, prev, state.state)
            } catch (err) {
                stderr(`AGM session update failed: ${err?.name ?? 'Error'}`)
            }
            const running = state.state === 'running'
            if (running && rt.runningSinceMs === null) rt.runningSinceMs = nowMs
            if (!running) rt.runningSinceMs = null
            if (running && rt.sessionStartMs === null) rt.sessionStartMs = nowMs
            const wasRunning = prev === 'running'
            if (running && !wasRunning) staleness?.timerStarted(index)
            else if (!running && wasRunning) staleness?.timerStopped(index)
            if (state.state === 'reset' && closed) {
                rt.sessionStartMs = null
                rt.windows?.reset()
                rt.buffer.clear()
                holder?.clear(index)
                gestureRouter.reset(index)
                try {
                    bookings.clear(index) // a booking's team size lasts one session (Requirement 30.7)
                } catch {
                    stderr('AGM could not clear the booking team size')
                }
                retryErasures() // on session close
            }
            sampler?.setState(index, state.state)
            gestureController?.setState(index, state.state)
            if (rt.regionMode !== 'off') {
                refreshRegion(rt).catch((err) =>
                    stderr(
                        `AGM calibration check failed (instance ${index}): ${err?.name ?? 'Error'}`
                    )
                )
            }
            rt.transcriber?.setRunning?.(running)
            return true
        },
        onSynced() {
            try {
                log.write({
                    kind: hasConnected ? 'reconnected' : 'connected',
                    sessionId: null,
                })
            } catch {
                stderr('AGM could not write a connection row')
            }
            hasConnected = true
        },
        onDisconnect(reason) {
            try {
                log.write({
                    kind: 'disconnected',
                    sessionId: null,
                    reason: reason ? String(reason) : null,
                })
            } catch {
                stderr('AGM could not write a connection row')
            }
        },
    })

    // 8. Evaluate each enabled instance every frame interval
    const inflight = new Set()
    const deps = {
        sender: client,
        log,
        cloud: model,
        clock,
        sessions,
        redactor: redactor ?? undefined,
        blur,
        onError: (err) =>
            stderr(`AGM log or send failure: ${err?.name ?? 'Error'}`),
    }
    function evaluateAll() {
        if (stopping) return
        for (const rt of runtimes.values()) {
            if (rt.busy) continue
            rt.busy = true
            try {
                rt.pipeline?.flush(clock()) // closes the watermark and processes queued segments in start order
            } catch (err) {
                stderr(
                    `AGM segment flush failed (instance ${rt.index}): ${err?.name ?? 'Error'}`
                )
            }
            const p = refreshRegion(rt)
                .catch((err) =>
                    stderr(
                        `AGM calibration check failed (instance ${rt.index}): ${err?.name ?? 'Error'}`
                    )
                )
                .then(() =>
                    evaluate(
                        {
                            ...(rt.regionCtx ? { region: rt.regionCtx } : {}),
                            instance: rt.index,
                            cfg: rt.cfg,
                            config,
                            view: rt.view,
                            progress: rt.progress,
                            library: rt.game,
                            synced: client.isSynced(),
                            engineState: rt.engineState,
                            averages: rt.game?.tickAverages,
                            gameLengthSec: rt.gameLengthSec,
                            runningSinceMs: rt.runningSinceMs ?? undefined,
                            frames: textOnly ? [] : () => loadFrames(rt.index),
                            transcriptBuffer: rt.buffer,
                            audioExclusion: rt.audioCfg?.enabled === true,
                        },
                        depsFor(rt)
                    )
                )
                .catch((err) =>
                    stderr(
                        `AGM evaluation failed (instance ${rt.index}): ${err?.name ?? 'Error'}`
                    )
                )
                .then(() => {
                    rt.busy = false
                    inflight.delete(p)
                })
            inflight.add(p)
        }
    }
    const evalTimer = setInterval(evaluateAll, config.frameIntervalSec * 1000)

    // 9. Sweeps: frames, Decision_Log transcripts and rows, open erasures
    function sweep() {
        for (const [name, fn] of [
            ['frame sweep', () => frameStore.sweep(clock())],
            ['decision log sweep', () => decisionLog.sweep(clock())],
        ]) {
            try {
                fn()
            } catch (err) {
                stderr(`AGM ${name} failed: ${err?.name ?? 'Error'}`)
            }
        }
        retryErasures()
        if (checkpointStore && shared) {
            try {
                const keepDays =
                    isNum(shared.logRetentionDays) &&
                    shared.logRetentionDays > 0
                        ? shared.logRetentionDays
                        : days.log
                checkpointStore.prune(clock(), keepDays * DAY_MS)
            } catch (err) {
                stderr(`AGM ingest_seen prune failed: ${err?.name ?? 'Error'}`)
            }
        }
        if (calibrationStore) {
            try {
                calibrationStore.sweep(
                    clock(),
                    isNum(config.frameRetentionSec)
                        ? config.frameRetentionSec
                        : 0
                )
            } catch (err) {
                stderr(`AGM calibration sweep failed: ${err?.name ?? 'Error'}`)
            }
        }
        for (const rt of runtimes.values()) rt.windows?.prune(clock())
        void staleness?.checkRetention() // Transcript_Log age check; read-only
    }
    sweep() // at startup
    const sweepTimer = setInterval(sweep, SWEEP_INTERVAL_MS)

    let shutdownPromise = null
    function shutdown() {
        shutdownPromise ??= (async () => {
            stopping = true
            clearInterval(evalTimer)
            clearInterval(sweepTimer)
            sampler?.stop()
            gestureController?.stop()
            staleness?.stop()
            client.close()
            for (const rt of runtimes.values()) {
                try {
                    await rt.transcriber?.stop()
                } catch {
                    // keep shutting down
                }
            }
            let timer
            await Promise.race([
                Promise.allSettled([...inflight]),
                new Promise((r) => {
                    timer = setTimeout(r, SHUTDOWN_WAIT_MS)
                }),
            ])
            clearTimeout(timer)
            try {
                await calibrationServer?.close()
            } catch {
                // keep shutting down
            }
            try {
                await regionPose?.close()
            } catch {
                // keep shutting down
            }
            await holder?.close()
            try {
                db.close()
            } catch {
                // already closed
            }
        })()
        return shutdownPromise
    }

    return { shutdown }
}

async function main() {
    let app
    try {
        app = await start()
    } catch (err) {
        if (err instanceof StartupRefusal) process.exit(err.exitCode)
        console.error(
            `AGM failed to start: ${err?.name ?? 'Error'}: ${err?.message ?? ''}`
        )
        process.exit(1)
    }
    const stop = () => {
        app.shutdown().then(
            () => process.exit(0),
            () => process.exit(1)
        )
    }
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    main()
}
