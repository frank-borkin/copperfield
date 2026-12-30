import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

/**
 * AGM configuration loader (Requirements 3.5, 11.1, 11.3, 11.4, 12.3, 13.4, 15.4, 15.5,
 * 16.1, 17.1, 19.2, 20.1, 20.3, 22.6).
 *
 * `loadConfig(env, fileText, secretsText)` is pure: it takes the environment and the text of
 * the optional untracked `agm/config/agm.json` (and `secrets.json`), merges them (environment
 * wins), applies defaults and validates the shape. Cross-field startup rules (governance gate,
 * privacy declaration, retention ordering, local host checks) live in startupValidation.js.
 *
 * The schema is strict: an unknown key at any fixed-shape level is rejected. Maps whose keys
 * are data (puzzle names, audio version text, provider `options`) are the only open levels.
 */

export class ConfigError extends Error {
    /** @param {string[]} issues */
    constructor(issues) {
        super('Invalid AGM configuration:\n- ' + issues.join('\n- '))
        this.name = 'ConfigError'
        this.issues = issues
    }
}

// Schema builders -----------------------------------------------------------

const str = { t: 'str' }
const num = { t: 'num' }
const bool = { t: 'bool' }
const any = { t: 'any' }
const strArr = { t: 'arr', of: str }
const oneOf = (values) => ({ t: 'enum', values })
const obj = (fields) => ({ t: 'obj', fields })
const map = (of) => ({ t: 'map', of })
const arr = (of) => ({ t: 'arr', of })

const governanceSchema = obj({
    dpiaRef: str,
    dpiaDate: str,
    liaRef: str,
    liaDate: str,
})

// Gesture route (Requirements 29 to 32). Every field is optional so the same shape serves as the
// per-instance override. Range rules live in startupValidation.js.
const gestureSchema = obj({
    enabled: bool,
    frameRate: num,
    frameWidth: num,
    majorityFraction: num,
    holdSec: num,
    windowSec: num,
    minVisiblePeople: num,
    keypointConfidence: num,
    headProximity: num,
    cooldownSec: num,
    minGapSec: num,
    deferralExpirySec: num,
    sourceTimeoutSec: num,
    expectedTeamSize: num,
    poseEstimator: obj({ kind: str, options: any }),
})

// Region_Vision route (Requirements 33 to 39).
const regionVisionSchema = obj({
    enabled: bool,
    calibration: str,
    fullFrames: bool,
    whenUnavailable: oneOf(['full-frames', 'no-frames']),
    changeThreshold: num,
    pixelDelta: num,
    confirmationCount: num,
    occlusion: obj({ personOverlapFraction: num, skinChangeFraction: num, maxOccludedSec: num }),
    drift: obj({
        shiftFraction: num,
        minCorrelation: num,
        lumaDelta: num,
        sharpnessRatio: num,
        confirmSamples: num,
        clearSamples: num,
    }),
    overlapAllowance: num,
    minRegionSize: num,
    staleCalibrationDays: num,
    maxCrops: num,
    requireModelConfirmation: bool,
})

const calibrationToolSchema = obj({
    enabled: bool,
    bind: str,
    port: num,
    dir: str,
    allowedHosts: strArr,
    operatorsFile: str,
})

const instanceSchema = obj({
    instanceId: num,
    cameraId: str,
    gesture: gestureSchema,
    regionVision: regionVisionSchema,
    enabled: bool,
    rtspUrl: str,
    cameras: strArr,
    tileWidth: num,
    tileHeight: num,
    audioUrl: str,
    gameKey: str,
    transcript: obj({ room: str, log: str, rotatedGlob: str, clockOffsetSec: num }),
    governance: governanceSchema,
    puzzles: map(
        obj({
            stages: arr(obj({ category: str, text: str })),
            stallSeconds: num,
            evidenceKeywords: strArr,
        })
    ),
    audioVersions: map(str),
})

// Shared-folder ingestion (Requirements 15.10, 23 to 25). Presence and range rules live in
// startupValidation.js so that each failure is reported with its own code.
const sharedTranscriptsSchema = obj({
    folder: str,
    pollIntervalSec: num,
    partialLineTimeoutSec: num,
    maxLineBytes: num,
    maxSegmentChars: num,
    maxBytesPerPoll: num,
    maxSegmentsPerMinute: num,
    maxFileBytes: num,
    malformedThreshold: obj({ count: num, periodSec: num }),
    stalenessSec: num,
    futureToleranceSec: num,
    clockSamples: num,
    writeLatencySec: num,
    maxPlausibleOffsetSec: num,
    settleSec: num,
    maxTranscriptAgeSec: num,
    logRetentionDays: num,
})

// Game audio exclusion and Track_List (Requirements 26, 27). Track entries are left open so a
// bad entry is dropped individually by validateStartup instead of failing the whole load.
const audioExclusionSchema = obj({
    enabled: bool,
    expectedTeamSize: num,
    requiredRegionTickItems: strArr,
    puzzles: map(obj({ evidenceKeywords: strArr })),
    introMedia: str,
    backgroundTrack: str,
    backgroundStates: arr(oneOf(['running'])),
    introDefaultSec: num,
    clipDefaultSec: num,
    latencySec: num,
    extraSec: num,
    minOverlapFraction: num,
    playbackChannels: strArr,
    trackMatch: obj({ threshold: num, lowerThreshold: num, minWords: num, adjacencyGapSec: num }),
    echo: obj({ recentClueSec: num, reactionWindowSec: num }),
    tracks: arr(any),
})

const configSchema = obj({
    serverUrl: str,
    minClueGapSec: num,
    defaultStallSec: num,
    frameIntervalSec: num,
    frameRetentionSec: num,
    logRetentionDays: num,
    transcriptRetentionDays: num,
    faceBlur: bool,
    selection: obj({
        maxFrames: num,
        maxTranscriptSec: num,
        everyNthFrame: num,
    }),
    mode: oneOf(['cloud', 'local']),
    decisionMode: oneOf(['vision', 'text-only']),
    textOnly: obj({ frameCapture: oneOf(['skip', 'view-only']) }),
    governance: governanceSchema,
    redaction: obj({
        enabled: bool,
        names: strArr,
        extraPatterns: arr(obj({ type: str, pattern: str, flags: str })),
    }),
    privacy: obj({
        providerName: str,
        region: str,
        providerRetentionDays: num,
        maxProviderRetentionDays: num,
        processorStatus: str,
        dpaRef: str,
        noTraining: bool,
        transferMechanism: str,
        transferRef: str,
    }),
    transcriber: obj({ kind: str, options: any }),
    cloudModel: obj({ kind: str, options: any, timeoutMs: num }),
    localModel: obj({
        kind: str,
        endpoint: str,
        model: str,
        timeoutMs: num,
    }),
    localHostAllowlist: strArr,
    operatorViewPort: num,
    alertWebhookUrl: str,
    sharedTranscripts: sharedTranscriptsSchema,
    gesture: gestureSchema,
    regionVision: regionVisionSchema,
    calibrationTool: calibrationToolSchema,
    games: map(audioExclusionSchema),
    instances: arr(instanceSchema),
})

// Names that suggest identification of people. Rejected explicitly so the error says why
// (Requirement 19.2); any other unknown key is rejected by the strict schema anyway.
const BIOMETRIC_KEY = /biometric|face.?(recogn|match|embed|print|id\b|identif)|embedding|recogni[sz]e|identif/i

function describe(v) {
    return Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v
}

function validate(schema, value, path, issues) {
    switch (schema.t) {
        case 'any':
            return
        case 'str':
            if (typeof value !== 'string') issues.push(`${path}: must be a string`)
            return
        case 'num':
            if (typeof value !== 'number' || !Number.isFinite(value))
                issues.push(`${path}: must be a finite number`)
            return
        case 'bool':
            if (typeof value !== 'boolean') issues.push(`${path}: must be a boolean`)
            return
        case 'enum':
            if (!schema.values.includes(value))
                issues.push(`${path}: must be one of ${schema.values.join(', ')}`)
            return
        case 'arr':
            if (!Array.isArray(value)) {
                issues.push(`${path}: must be an array`)
                return
            }
            value.forEach((v, i) => validate(schema.of, v, `${path}[${i}]`, issues))
            return
        case 'map':
            if (describe(value) !== 'object') {
                issues.push(`${path}: must be an object`)
                return
            }
            for (const [k, v] of Object.entries(value))
                validate(schema.of, v, `${path}.${k}`, issues)
            return
        case 'obj':
            if (describe(value) !== 'object') {
                issues.push(`${path}: must be an object`)
                return
            }
            for (const [k, v] of Object.entries(value)) {
                const child = schema.fields[k]
                const here = path ? `${path}.${k}` : k
                if (!child) {
                    issues.push(
                        BIOMETRIC_KEY.test(k)
                            ? `${here}: recognition, matching or identification of people is not supported`
                            : `${here}: unknown key`
                    )
                    continue
                }
                validate(child, v, here, issues)
            }
            return
    }
}

// Merging -------------------------------------------------------------------

function isPlainObject(v) {
    return describe(v) === 'object'
}

function deepMerge(base, over) {
    if (!isPlainObject(base) || !isPlainObject(over)) return over === undefined ? base : over
    const out = { ...base }
    for (const [k, v] of Object.entries(over)) out[k] = deepMerge(base[k], v)
    return out
}

function parseJson(text, label) {
    if (text === undefined || text === null || String(text).trim() === '') return {}
    try {
        const v = JSON.parse(text)
        if (!isPlainObject(v)) throw new Error('top level must be an object')
        return v
    } catch (e) {
        throw new ConfigError([`${label}: ${e.message}`])
    }
}

const toNum = (s) => (s.trim() === '' ? NaN : Number(s))
const toBool = (s) => (/^(1|true|yes|on)$/i.test(s) ? true : /^(0|false|no|off)$/i.test(s) ? false : s)

// Environment variable -> config path. Environment wins over the file.
const ENV_MAP = [
    ['AGM_SERVER_URL', ['serverUrl'], String],
    ['AGM_MIN_CLUE_GAP_SEC', ['minClueGapSec'], toNum],
    ['AGM_DEFAULT_STALL_SEC', ['defaultStallSec'], toNum],
    ['AGM_FRAME_INTERVAL_SEC', ['frameIntervalSec'], toNum],
    ['AGM_FRAME_RETENTION_SEC', ['frameRetentionSec'], toNum],
    ['AGM_LOG_RETENTION_DAYS', ['logRetentionDays'], toNum],
    ['AGM_TRANSCRIPT_RETENTION_DAYS', ['transcriptRetentionDays'], toNum],
    ['AGM_FACE_BLUR', ['faceBlur'], toBool],
    ['AGM_MODE', ['mode'], String],
    ['AGM_DECISION_MODE', ['decisionMode'], String],
    ['AGM_TEXT_ONLY_FRAME_CAPTURE', ['textOnly', 'frameCapture'], String],
    ['AGM_REDACTION_ENABLED', ['redaction', 'enabled'], toBool],
    ['AGM_OPERATOR_VIEW_PORT', ['operatorViewPort'], toNum],
    ['AGM_ALERT_WEBHOOK_URL', ['alertWebhookUrl'], String],
]

function envOverlay(env) {
    const out = {}
    for (const [name, path, conv] of ENV_MAP) {
        const raw = env[name]
        if (raw === undefined || raw === '') continue
        let node = out
        path.slice(0, -1).forEach((p) => (node = node[p] ??= {}))
        node[path[path.length - 1]] = conv(raw)
    }
    return out
}

function regionVisionDefaults(rv) {
    return {
        ...rv,
        enabled: rv?.enabled ?? false,
        fullFrames: rv?.fullFrames ?? false,
        whenUnavailable: rv?.whenUnavailable ?? 'full-frames',
        confirmationCount: rv?.confirmationCount ?? 3,
        overlapAllowance: rv?.overlapAllowance ?? 0,
        minRegionSize: rv?.minRegionSize ?? 0.02,
        requireModelConfirmation: rv?.requireModelConfirmation ?? false,
    }
}

function withDefaults(cfg) {
    return {
        ...cfg,
        mode: cfg.mode ?? 'cloud',
        decisionMode: cfg.decisionMode ?? 'vision',
        redaction: { ...cfg.redaction, enabled: cfg.redaction?.enabled ?? true },
        textOnly: { ...cfg.textOnly, frameCapture: cfg.textOnly?.frameCapture ?? 'skip' },
        instances: cfg.instances ?? [],
        gesture: {
            ...cfg.gesture,
            enabled: cfg.gesture?.enabled ?? false,
            majorityFraction: cfg.gesture?.majorityFraction ?? 0.5,
            holdSec: cfg.gesture?.holdSec ?? 1,
            minVisiblePeople: cfg.gesture?.minVisiblePeople ?? 2,
            sourceTimeoutSec: cfg.gesture?.sourceTimeoutSec ?? 30,
        },
        regionVision: regionVisionDefaults(cfg.regionVision),
        calibrationTool: {
            ...cfg.calibrationTool,
            enabled: cfg.calibrationTool?.enabled ?? false,
            bind: cfg.calibrationTool?.bind ?? '127.0.0.1',
            dir: cfg.calibrationTool?.dir ?? 'config/agm-calibrations',
        },
        ...(isPlainObject(cfg.games)
            ? {
                  games: Object.fromEntries(
                      Object.entries(cfg.games).map(([k, g]) => [k, { ...g, enabled: g.enabled ?? true }])
                  ),
              }
            : {}),
    }
}

/**
 * @param {Record<string,string|undefined>} env
 * @param {string} [fileText]    contents of agm/config/agm.json, if present
 * @param {string} [secretsText] contents of agm/config/secrets.json, if present
 * @returns the validated config. Secrets are held on a non-enumerable `secrets` property so
 *   they do not appear in JSON.stringify or logging of the config object.
 * @throws {ConfigError} listing every issue, each naming the failing field
 */
export function loadConfig(env = {}, fileText, secretsText) {
    const issues = []
    let file = {}
    let secretsFile = {}
    try {
        file = parseJson(fileText, 'agm.json')
    } catch (e) {
        issues.push(...e.issues)
    }
    try {
        secretsFile = parseJson(secretsText, 'secrets.json')
    } catch (e) {
        issues.push(...e.issues)
    }

    const merged = deepMerge(file, envOverlay(env))
    validate(configSchema, merged, '', issues)

    const secrets = {
        agmSharedSecret: env.AGM_SHARED_SECRET || secretsFile.AGM_SHARED_SECRET || '',
        cloudModelApiKey: env.CLOUD_MODEL_API_KEY || secretsFile.CLOUD_MODEL_API_KEY || '',
        localModelApiKey: env.LOCAL_MODEL_API_KEY || secretsFile.LOCAL_MODEL_API_KEY || '',
    }
    for (const [k, v] of Object.entries(secretsFile))
        if (!['AGM_SHARED_SECRET', 'CLOUD_MODEL_API_KEY', 'LOCAL_MODEL_API_KEY'].includes(k))
            issues.push(`secrets.json.${k}: unknown key`)
        else if (typeof v !== 'string') issues.push(`secrets.json.${k}: must be a string`)

    // Required fields
    if (typeof merged.serverUrl !== 'string' || merged.serverUrl.trim() === '')
        issues.push('serverUrl: required')
    if (!secrets.agmSharedSecret) issues.push('AGM_SHARED_SECRET: required (environment or secrets.json)')
    if (!Array.isArray(merged.instances)) issues.push('instances: required')
    else {
        const seen = new Set()
        merged.instances.forEach((inst, i) => {
            if (!isPlainObject(inst)) return
            const p = `instances[${i}]`
            if (!Number.isInteger(inst.instanceId) || inst.instanceId < 0)
                issues.push(`${p}.instanceId: required, a non-negative integer`)
            else if (seen.has(inst.instanceId)) issues.push(`${p}.instanceId: duplicate`)
            else seen.add(inst.instanceId)
            // Requirement 11.1: enabled only where set; absent means disabled
            if (inst.enabled === true && (typeof inst.rtspUrl !== 'string' || !inst.rtspUrl.trim()))
                issues.push(`${p}.rtspUrl: required for an enabled instance`)
        })
    }

    if (issues.length) throw new ConfigError(issues)

    const config = withDefaults(merged)
    config.instances = config.instances.map((inst) => ({
        ...inst,
        enabled: inst.enabled === true,
        cameraId: inst.cameraId ?? 'default',
        puzzles: inst.puzzles ?? {},
        audioVersions: inst.audioVersions ?? {},
    }))
    Object.defineProperty(config, 'secrets', { value: Object.freeze(secrets), enumerable: false })
    return config
}

const here = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_CONFIG_DIR = join(here, '..', 'config')

/** Reads the optional untracked files from `dir` and calls loadConfig. */
export function loadConfigFromDisk(env = process.env, dir = DEFAULT_CONFIG_DIR) {
    const read = (name) => {
        const p = join(dir, name)
        return existsSync(p) ? readFileSync(p, 'utf8') : undefined
    }
    return loadConfig(env, read('agm.json'), read('secrets.json'))
}
