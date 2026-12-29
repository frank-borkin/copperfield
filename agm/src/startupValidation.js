import { isIP } from 'node:net'
import { isAbsolute, resolve, sep } from 'node:path'
import { validatePoseKind } from './providers/index.js'
import { hostAllowed, isLocalAddress, normalizeHost } from './localHostGuard.js'

/**
 * Startup validation (Requirements 13.4, 13.5, 15.5, 15.8, 16.1 to 16.5, 17.2 to 17.4,
 * 20.1, 20.5, 21.1, 21.5, 21.7).
 *
 * `validateStartup` is pure. It runs once before any socket, camera or provider starts.
 *
 * @typedef {{ code: string, field: string, message: string }} ConfigIssue
 *
 * @param {object} config    output of loadConfig
 * @param {{ transcriber?: Map<string, {locality: string}>, model?: Map<string, {locality: string}> }} registry
 *   the provider registry (see providers/registry.js)
 * @param {Date|string} today  a Date, or a `YYYY-MM-DD` string
 * @param {{ resolved?: Map<string, string[]> | Record<string, string[]> }} [options]
 *   `resolved` holds the addresses each hostname in `localHostAllowlist` resolves to. Resolve
 *   them first with `resolveAllowlist`. When it is omitted, hostname entries are not checked
 *   here (the guarded transport checks every connection). When it is given, a hostname
 *   missing from it, or resolving to any non-local address, is fatal.
 * @returns {{ fatal: ConfigIssue[],
 *             droppedEntries: ConfigIssue[],                 // Track_List entries dropped (27.2)
 *             effectiveAudio: Map<string, object>,           // per gameKey, valid games, valid tracks only
 *             gameIssues: Map<string, ConfigIssue[]>,        // per gameKey, game audio config issues
 *             instanceRefusals: Map<number, ConfigIssue[]>,  // keyed by instanceId
 *             effectiveGovernance: Map<number, object>,      // keyed by instanceId
 *             gestureRefusals: Map<number, ConfigIssue[]>,   // Gesture_Pipeline not started; instance continues (29 to 33)
 *             regionRefusals: Map<number, ConfigIssue[]>,    // Region_Vision off; instance continues (36 to 39)
 *             effectiveGesture: Map<number, object>,         // defaults merged with override; enabled false when refused
 *             effectiveRegionVision: Map<number, object>,
 *             regionStateRows: { instanceId: number, reason_category: 'text_only'|'full_frames_enabled' }[],
 *             calibrationToolRefusals: ConfigIssue[] }}      // non-empty: start no Calibration_Tool (35.6, 35.7)
 */
export function validateStartup(config, registry, today, options = {}) {
    const fatal = []
    const instanceRefusals = new Map()
    const effectiveGovernance = new Map()
    const droppedEntries = []
    const effectiveAudio = new Map()
    const gameIssues = new Map()
    const cfg = config ?? {}
    const issue = (code, field, text) => ({ code, field, message: `${field}: ${text}` })
    const fail = (code, field, text) => fatal.push(issue(code, field, text))

    const mode = cfg.mode ?? 'cloud'
    const decisionMode = cfg.decisionMode ?? 'vision'

    if (mode !== 'cloud' && mode !== 'local') fail('invalid_mode', 'mode', 'must be cloud or local')
    if (decisionMode !== 'vision' && decisionMode !== 'text-only')
        fail('invalid_decision_mode', 'decisionMode', 'must be vision or text-only')

    // Retention (15.5, 15.8)
    const goodDays = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
    if (!goodDays(cfg.logRetentionDays))
        fail('retention', 'logRetentionDays', 'required, a non-negative number')
    if (!goodDays(cfg.transcriptRetentionDays))
        fail('retention', 'transcriptRetentionDays', 'required, a non-negative number')
    if (
        goodDays(cfg.logRetentionDays) &&
        goodDays(cfg.transcriptRetentionDays) &&
        cfg.transcriptRetentionDays > cfg.logRetentionDays
    )
        fail(
            'retention_order',
            'transcriptRetentionDays',
            'must not exceed logRetentionDays'
        )

    // Redaction (15.4)
    if (cfg.redaction?.enabled !== false) checkRedaction(cfg.redaction ?? {}, fail)

    // Governance gate per instance (13.4, 13.5)
    const todayStr = toDateString(today)
    for (const inst of Array.isArray(cfg.instances) ? cfg.instances : []) {
        const gov = { ...(cfg.governance ?? {}), ...(inst.governance ?? {}) }
        effectiveGovernance.set(inst.instanceId, gov)
        if (inst.enabled !== true) continue
        const reasons = []
        for (const [refKey, dateKey] of [
            ['dpiaRef', 'dpiaDate'],
            ['liaRef', 'liaDate'],
        ]) {
            const p = (k) => `instances[${inst.instanceId}].governance.${k}`
            if (!nonBlank(gov[refKey]))
                reasons.push(issue('governance', p(refKey), 'required, a non-blank reference'))
            if (!validPastOrToday(gov[dateKey], todayStr))
                reasons.push(
                    issue(
                        'governance',
                        p(dateKey),
                        'must be a valid YYYY-MM-DD date that is today or earlier'
                    )
                )
        }
        if (reasons.length) instanceRefusals.set(inst.instanceId, reasons)
    }

    // Shared-folder ingestion, game audio and Track_List (Requirements 23 to 27)
    const shared = checkSharedTranscripts(cfg.sharedTranscripts, fail)
    checkGames(cfg.games, issue, droppedEntries, effectiveAudio, gameIssues)
    checkInstanceTranscripts(cfg, shared, gameIssues, issue, instanceRefusals)

    // Gesture, Region_Vision and Calibration_Tool (Requirements 29 to 40). None is fatal.
    const gestureRefusals = new Map()
    const regionRefusals = new Map()
    const effectiveGesture = new Map()
    const effectiveRegionVision = new Map()
    const regionStateRows = []
    for (const inst of Array.isArray(cfg.instances) ? cfg.instances : []) {
        const id = inst.instanceId
        const prefix = `instances[${id}]`
        const on = inst.enabled === true
        const g = mergeGesture(cfg.gesture, inst.gesture)
        if (on && g.enabled) {
            const why = gestureProblems(g, inst, cfg.minClueGapSec, issue, prefix)
            if (why.length) {
                gestureRefusals.set(id, why)
                g.enabled = false
            }
        } else g.enabled = false
        effectiveGesture.set(id, g)

        const r = mergeRegion(cfg.regionVision, inst.regionVision)
        if (on && r.enabled) {
            if (decisionMode === 'text-only') {
                r.enabled = false
                regionStateRows.push({ instanceId: id, reason_category: 'text_only' })
            } else {
                const why = regionProblems(r, issue, prefix)
                if (why.length) {
                    regionRefusals.set(id, why)
                    r.enabled = false
                } else if (r.fullFrames === true)
                    regionStateRows.push({ instanceId: id, reason_category: 'full_frames_enabled' })
            }
        } else r.enabled = false
        effectiveRegionVision.set(id, r)
    }
    const calibrationToolRefusals = checkCalibrationTool(cfg.calibrationTool, issue)

    // Model and transcriber providers
    const transcriberKind = cfg.transcriber?.kind
    if (transcriberKind !== undefined) {
        const f = registry?.transcriber?.get(transcriberKind)
        if (!f) fail('unknown_provider', 'transcriber.kind', `unknown kind '${transcriberKind}'`)
        else if (f.locality !== 'local')
            fail('remote_transcriber', 'transcriber.kind', `'${transcriberKind}' is not a local provider`)
    }

    if (mode === 'cloud') checkPrivacy(cfg.privacy, fail)
    else if (mode === 'local') checkLocal(cfg, registry, options.resolved, fail)

    return {
        fatal,
        instanceRefusals,
        droppedEntries,
        effectiveAudio,
        gameIssues,
        effectiveGovernance,
        gestureRefusals,
        regionRefusals,
        effectiveGesture,
        effectiveRegionVision,
        regionStateRows,
        calibrationToolRefusals,
    }
}

// Gesture, Region_Vision, Calibration_Tool (29 to 40) --------------------------

const GESTURE_DEFAULTS = {
    enabled: false, frameWidth: 640, majorityFraction: 0.5, holdSec: 1,
    minVisiblePeople: 2, sourceTimeoutSec: 30,
}
const REGION_DEFAULTS = {
    enabled: false, fullFrames: false, whenUnavailable: 'full-frames', changeThreshold: 0.15,
    pixelDelta: 28, confirmationCount: 3, overlapAllowance: 0, minRegionSize: 0.02,
    requireModelConfirmation: false,
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const posInt = (v) => Number.isInteger(v) && v > 0
const inRange = (v, lo, hi, loOpen = false, hiOpen = false) =>
    typeof v === 'number' && Number.isFinite(v) &&
    (loOpen ? v > lo : v >= lo) && (hiOpen ? v < hi : v <= hi)

function mergeGesture(global, override) {
    return { ...GESTURE_DEFAULTS, ...(isObj(global) ? global : {}), ...(isObj(override) ? override : {}) }
}

function mergeRegion(global, override) {
    const g = isObj(global) ? global : {}
    const o = isObj(override) ? override : {}
    return {
        ...REGION_DEFAULTS, ...g, ...o,
        occlusion: { ...(isObj(g.occlusion) ? g.occlusion : {}), ...(isObj(o.occlusion) ? o.occlusion : {}) },
        drift: { ...(isObj(g.drift) ? g.drift : {}), ...(isObj(o.drift) ? o.drift : {}) },
    }
}

function gestureProblems(g, inst, minClueGapSec, issue, prefix) {
    const out = []
    const bad = (name, text) => out.push(issue('gesture', `${prefix}.gesture.${name}`, text))
    if (!inRange(g.frameRate, 2, 5)) bad('frameRate', 'required, a number from 2 to 5')
    if (!inRange(g.majorityFraction, 0, 1, false, true)) bad('majorityFraction', 'must be at least 0 and below 1')
    if (!positive(g.holdSec)) bad('holdSec', 'required, a positive number')
    if (!positive(g.windowSec)) bad('windowSec', 'required, a positive number')
    else if (positive(g.holdSec) && g.windowSec < g.holdSec) bad('windowSec', 'must not be below holdSec')
    if (!posInt(g.minVisiblePeople)) bad('minVisiblePeople', 'must be a positive integer')
    if (!inRange(g.keypointConfidence, 0, 1)) bad('keypointConfidence', 'required, a number from 0 to 1')
    if (!positive(g.headProximity)) bad('headProximity', 'required, a positive number')
    if (!nonNegative(g.cooldownSec)) bad('cooldownSec', 'required, a non-negative number')
    if (!positive(g.deferralExpirySec)) bad('deferralExpirySec', 'required, a positive number')
    if (present(g.expectedTeamSize) && !posInt(g.expectedTeamSize))
        bad('expectedTeamSize', 'must be a positive integer')
    if (!positive(g.minGapSec) || !(positive(minClueGapSec) ? g.minGapSec < minClueGapSec : true))
        bad('minGapSec', 'required, a positive number shorter than minClueGapSec')
    const kind = g.poseEstimator?.kind
    if (!nonBlank(kind)) bad('poseEstimator', 'required, with a local kind')
    else
        for (const m of validatePoseKind(kind))
            out.push(issue('gesture', `${prefix}.gesture.poseEstimator.kind`, m.replace(/^poseEstimator\.kind: /, '')))
    if (!nonBlank(inst.rtspUrl)) out.push(issue('gesture', `${prefix}.rtspUrl`, 'required when gesture is enabled'))
    return out
}

function regionProblems(r, issue, prefix) {
    const out = []
    const bad = (name, text) => out.push(issue('region_vision', `${prefix}.regionVision.${name}`, text))
    if (!nonBlank(r.calibration)) bad('calibration', 'required, a path')
    if (!inRange(r.changeThreshold, 0, 1, true)) bad('changeThreshold', 'must be above 0 and at most 1')
    if (!inRange(r.pixelDelta, 1, 255)) bad('pixelDelta', 'must be from 1 to 255')
    if (!posInt(r.confirmationCount)) bad('confirmationCount', 'must be a positive integer')
    const o = r.occlusion
    if (!inRange(o.personOverlapFraction, 0, 1, true)) bad('occlusion.personOverlapFraction', 'required, above 0 and at most 1')
    if (!inRange(o.skinChangeFraction, 0, 1, true)) bad('occlusion.skinChangeFraction', 'required, above 0 and at most 1')
    if (!positive(o.maxOccludedSec)) bad('occlusion.maxOccludedSec', 'required, a positive number')
    const d = r.drift
    if (!inRange(d.shiftFraction, 0, 1, true)) bad('drift.shiftFraction', 'required, above 0 and at most 1')
    if (!inRange(d.minCorrelation, 0, 1)) bad('drift.minCorrelation', 'required, a number from 0 to 1')
    if (!inRange(d.lumaDelta, 0, 255, true)) bad('drift.lumaDelta', 'required, above 0 and at most 255')
    if (!inRange(d.sharpnessRatio, 0, 1, true)) bad('drift.sharpnessRatio', 'required, above 0 and at most 1')
    if (!posInt(d.confirmSamples)) bad('drift.confirmSamples', 'required, a positive integer')
    if (!posInt(d.clearSamples)) bad('drift.clearSamples', 'required, a positive integer')
    if (!inRange(r.overlapAllowance, 0, 1, false, true)) bad('overlapAllowance', 'must be at least 0 and below 1')
    if (!inRange(r.minRegionSize, 0, 1, true, true)) bad('minRegionSize', 'must be above 0 and below 1')
    if (!positive(r.staleCalibrationDays)) bad('staleCalibrationDays', 'required, a positive number')
    if (present(r.maxCrops) && !posInt(r.maxCrops)) bad('maxCrops', 'must be a positive integer')
    if (r.whenUnavailable !== 'full-frames' && r.whenUnavailable !== 'no-frames')
        bad('whenUnavailable', 'must be full-frames or no-frames')
    return out
}

/** The operators file is checked for a path only. Its contents are read when the tool starts. */
function checkCalibrationTool(ct, issue) {
    if (!isObj(ct) || ct.enabled !== true) return []
    const out = []
    const bad = (name, text) => out.push(issue('calibration_tool', `calibrationTool.${name}`, text))
    const bind = ct.bind === undefined ? '127.0.0.1' : ct.bind
    const host = typeof bind === 'string' ? normalizeHost(bind) : ''
    if (!(host === 'localhost' || isLocalAddress(host)))
        bad('bind', 'must be a loopback or private LAN address')
    if (!nonBlank(ct.operatorsFile)) bad('operatorsFile', 'required, a path')
    const hosts = ct.allowedHosts
    if (!Array.isArray(hosts) || !hosts.some(nonBlank)) bad('allowedHosts', 'required, at least one host')
    return out
}

// Shared folder, game audio, Track_List (23 to 27) ---------------------------

const MAX_LYRICS_CHARS = 20000
const SHARED_LIMITS = [
    'partialLineTimeoutSec', 'maxLineBytes', 'maxSegmentChars', 'maxBytesPerPoll',
    'maxSegmentsPerMinute', 'maxFileBytes', 'stalenessSec', 'futureToleranceSec',
    'clockSamples', 'settleSec', 'maxTranscriptAgeSec', 'logRetentionDays',
]

const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0
const nonNegative = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const present = (v) => v !== undefined && v !== null

/** @returns {{ folder: string }|null} the usable folder, or null when absent or invalid */
function checkSharedTranscripts(st, fail) {
    if (!present(st)) return null
    const before = (st && typeof st === 'object' && st) || {}
    let ok = true
    const bad = (code, field, text) => {
        ok = false
        fail(code, field, text)
    }
    if (!nonBlank(before.folder) || !isAbsolute(before.folder))
        bad('shared_folder', 'sharedTranscripts.folder', 'required, an absolute path')
    if (!positive(before.pollIntervalSec) || before.pollIntervalSec > 5)
        bad('shared_folder', 'sharedTranscripts.pollIntervalSec', 'required, above 0 and at most 5')
    for (const k of SHARED_LIMITS)
        if (!positive(before[k])) bad('shared_folder', `sharedTranscripts.${k}`, 'required, a positive number')
    const mt = before.malformedThreshold
    if (!positive(mt?.count))
        bad('shared_folder', 'sharedTranscripts.malformedThreshold.count', 'required, a positive number')
    if (!positive(mt?.periodSec))
        bad('shared_folder', 'sharedTranscripts.malformedThreshold.periodSec', 'required, a positive number')
    return ok ? { folder: before.folder } : { folder: null }
}

function checkGames(games, issue, droppedEntries, effectiveAudio, gameIssues) {
    if (!games || typeof games !== 'object') return
    for (const [key, g0] of Object.entries(games)) {
        const g = g0 && typeof g0 === 'object' ? g0 : {}
        const issues = []
        const bad = (name, text) => issues.push(issue('game_audio', `games.${key}.${name}`, text))
        for (const k of ['latencySec', 'extraSec', 'clipDefaultSec', 'introDefaultSec'])
            if (!nonNegative(g[k])) bad(k, 'required, a non-negative number')
        if (!(positive(g.minOverlapFraction) && g.minOverlapFraction <= 1))
            bad('minOverlapFraction', 'required, above 0 and at most 1')
        const tm = g.trackMatch
        if (!(nonNegative(tm?.lowerThreshold) && positive(tm?.threshold) &&
              tm.lowerThreshold < tm.threshold && tm.threshold <= 1))
            bad('trackMatch', 'thresholds must satisfy 0 <= lowerThreshold < threshold <= 1')
        if (!(Number.isInteger(tm?.minWords) && tm.minWords >= 1))
            bad('trackMatch.minWords', 'required, an integer of at least 1')
        for (const k of ['recentClueSec', 'reactionWindowSec'])
            if (!nonNegative(g.echo?.[k])) bad(`echo.${k}`, 'required, a non-negative number')

        const tracks = []
        const list = g.tracks === undefined ? [] : g.tracks
        if (!Array.isArray(list)) bad('tracks', 'must be an array')
        else
            list.forEach((t, i) => {
                const why = trackProblem(t)
                if (why)
                    droppedEntries.push(
                        issue('track_entry', `games.${key}.tracks[${i}]`, `game '${key}' entry ${i} dropped: ${why}`)
                    )
                else tracks.push(t)
            })
        if (issues.length) gameIssues.set(key, issues)
        else effectiveAudio.set(key, { ...g, enabled: g.enabled ?? true, tracks })
    }
}

function trackProblem(t) {
    if (!t || typeof t !== 'object' || Array.isArray(t)) return 'not an object'
    if (!nonBlank(t.path)) return 'path missing'
    if (!nonBlank(t.title)) return 'title missing'
    if (!positive(t.durationSec)) return 'durationSec must be a positive finite number'
    if (t.lyrics !== undefined) {
        if (typeof t.lyrics !== 'string') return 'lyrics must be a string'
        if (t.lyrics.length > MAX_LYRICS_CHARS) return `lyrics exceed ${MAX_LYRICS_CHARS} characters`
    }
    return null
}

function logPathProblem(log, folder) {
    if (!nonBlank(log)) return 'required'
    if (isAbsolute(log) || /^[A-Za-z]:|^[\\/]/.test(log)) return 'must be relative to sharedTranscripts.folder'
    if (log.includes('..')) return 'must not contain ..'
    if (log.includes('\0')) return 'must not contain a NUL character'
    if (folder) {
        const root = resolve(folder)
        if (!resolve(root, log).startsWith(root + sep)) return 'resolves outside sharedTranscripts.folder'
    }
    return null
}

function checkInstanceTranscripts(cfg, shared, gameIssues, issue, instanceRefusals) {
    const instances = (Array.isArray(cfg.instances) ? cfg.instances : []).filter((i) => i.enabled === true)
    const add = (inst, code, field, text) => {
        const list = instanceRefusals.get(inst.instanceId) ?? []
        list.push(issue(code, `instances[${inst.instanceId}].${field}`, text))
        instanceRefusals.set(inst.instanceId, list)
    }
    const logs = new Map()
    for (const inst of instances) {
        if (present(inst.transcript)) {
            const t = inst.transcript
            if (!present(cfg.sharedTranscripts))
                add(inst, 'transcript', 'transcript', 'requires sharedTranscripts')
            if (present(inst.audioUrl))
                add(inst, 'transcript', 'audioUrl', 'must not be set with transcript (the AGM must not receive audio)')
            const why = logPathProblem(t?.log, shared?.folder)
            if (why) add(inst, 'transcript', 'transcript.log', why)
            else {
                const k = shared?.folder ? resolve(shared.folder, t.log) : t.log
                logs.set(k, [...(logs.get(k) ?? []), inst])
            }
        } else if (!present(cfg.transcriber)) {
            add(inst, 'transcript', 'transcript', 'required when no global transcriber is configured')
        }
        const g = inst.gameKey
        if (!nonBlank(g) || !cfg.games || !Object.hasOwn(cfg.games, g))
            add(inst, 'game_audio', 'gameKey', 'required, and must name an entry in games')
        else if (gameIssues.has(g))
            add(inst, 'game_audio', 'gameKey', `game '${g}' has invalid audio configuration`)
    }
    for (const group of logs.values())
        if (group.length > 1)
            for (const inst of group) add(inst, 'transcript', 'transcript.log', 'duplicates another instance')
}

// Redaction -----------------------------------------------------------------

const PLACEHOLDER_WORDS = ['email', 'phone', 'address', 'postcode', 'name']

function checkRedaction(redaction, fail) {
    const placeholders = new Set(PLACEHOLDER_WORDS)
    const extras = Array.isArray(redaction.extraPatterns) ? redaction.extraPatterns : []
    extras.forEach((p, i) => {
        const field = `redaction.extraPatterns[${i}]`
        if (typeof p?.type === 'string' && p.type.trim()) placeholders.add(bare(p.type))
        if (typeof p?.pattern !== 'string') {
            fail('redaction_pattern', `${field}.pattern`, 'must be a string')
            return
        }
        try {
            new RegExp(p.pattern, typeof p.flags === 'string' ? p.flags : '')
        } catch (e) {
            fail('redaction_pattern', `${field}.pattern`, `does not compile (${e.message})`)
        }
    })
    const names = Array.isArray(redaction.names) ? redaction.names : []
    names.forEach((n, i) => {
        if (typeof n === 'string' && placeholders.has(bare(n)))
            fail('redaction_name', `redaction.names[${i}]`, 'must not equal a placeholder word')
    })
}

function bare(s) {
    return String(s).trim().replace(/^\[|\]$/g, '').toLowerCase()
}

// Cloud_Mode (16, 17) ---------------------------------------------------------

const UK = new Set(['GB'])
const EEA = new Set([
    'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT',
    'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
    'IS', 'LI', 'NO',
])

/**
 * @param {string} code
 * @returns {'uk'|'eea'|'restricted'} unknown or malformed codes are restricted
 */
export function regionClass(code) {
    const c = String(code ?? '').trim().toUpperCase()
    if (UK.has(c)) return 'uk'
    if (EEA.has(c)) return 'eea'
    return 'restricted'
}

function checkPrivacy(privacy, fail) {
    if (privacy === undefined || privacy === null || typeof privacy !== 'object') {
        fail('privacy', 'privacy', 'required in cloud mode')
        return
    }
    if (!nonBlank(privacy.providerName)) fail('privacy', 'privacy.providerName', 'required')
    if (!nonBlank(privacy.region)) fail('privacy', 'privacy.region', 'required')
    if (privacy.processorStatus !== 'processor')
        fail('privacy', 'privacy.processorStatus', 'must be processor')
    if (!nonBlank(privacy.dpaRef)) fail('privacy', 'privacy.dpaRef', 'required, a non-blank reference')
    if (privacy.noTraining !== true) fail('privacy', 'privacy.noTraining', 'must be true')

    const goodDays = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
    if (!goodDays(privacy.maxProviderRetentionDays))
        fail('privacy', 'privacy.maxProviderRetentionDays', 'required, a non-negative number')
    if (!goodDays(privacy.providerRetentionDays))
        fail('privacy', 'privacy.providerRetentionDays', 'required, a non-negative number')
    else if (
        privacy.providerRetentionDays !== 0 &&
        goodDays(privacy.maxProviderRetentionDays) &&
        privacy.providerRetentionDays > privacy.maxProviderRetentionDays
    )
        fail(
            'privacy',
            'privacy.providerRetentionDays',
            'must be 0 or at most maxProviderRetentionDays'
        )

    if (nonBlank(privacy.region) && regionClass(privacy.region) === 'restricted' && !nonBlank(privacy.transferMechanism))
        fail(
            'transfer',
            'privacy.transferMechanism',
            'required when the provider region is outside the UK and EEA'
        )
}

// Local_Mode (20, 21) ---------------------------------------------------------

function checkLocal(cfg, registry, resolved, fail) {
    const lm = cfg.localModel
    if (!lm || typeof lm !== 'object') {
        fail('local_model', 'localModel', 'required in local mode')
    } else {
        if (!nonBlank(lm.endpoint)) fail('local_model', 'localModel.endpoint', 'required')
        if (!nonBlank(lm.model)) fail('local_model', 'localModel.model', 'required')
    }

    const allowlist = cfg.localHostAllowlist
    const entries = Array.isArray(allowlist) ? allowlist : []

    if (nonBlank(lm?.endpoint)) {
        let host = null
        try {
            host = new URL(lm.endpoint).hostname
        } catch {
            fail('local_model', 'localModel.endpoint', 'is not a valid URL')
        }
        if (host !== null && !hostAllowed(host, entries))
            fail('allowlist', 'localModel.endpoint', 'host is not in localHostAllowlist')
    }

    const lookup = resolved instanceof Map ? resolved : resolved ? new Map(Object.entries(resolved)) : null
    entries.forEach((entry, i) => {
        const field = `localHostAllowlist[${i}]`
        if (typeof entry !== 'string' || entry.trim() === '') {
            fail('allowlist', field, 'must be a non-blank string')
            return
        }
        const host = normalizeHost(entry)
        if (isIP(host)) {
            if (!isLocalAddress(host))
                fail('allowlist', field, 'must be a loopback or private LAN address')
        } else if (lookup) {
            const addrs = lookup.get(host)
            if (!Array.isArray(addrs) || addrs.length === 0)
                fail('allowlist', field, 'hostname did not resolve')
            else if (!addrs.every(isLocalAddress))
                fail('allowlist', field, 'hostname resolves to a non-local address')
        }
    })

    for (const [field, kind] of [
        ['localModel.kind', lm?.kind],
        ['cloudModel.kind', cfg.cloudModel?.kind],
    ]) {
        if (kind === undefined) continue
        const f = registry?.model?.get(kind)
        if (f && f.locality === 'remote')
            fail('remote_provider', field, `'${kind}' is a remote provider and cannot be used in local mode`)
    }
}

/**
 * Resolves each hostname entry of the allowlist (IP literals are skipped) for the
 * `resolved` option of validateStartup.
 * @param {string[]} allowlist
 * @param {(host: string, opts: {all: true}) => Promise<{address: string}[]>} lookup  e.g. dns.promises.lookup
 * @returns {Promise<Map<string, string[]>>}
 */
export async function resolveAllowlist(allowlist, lookup) {
    const out = new Map()
    for (const entry of Array.isArray(allowlist) ? allowlist : []) {
        if (typeof entry !== 'string') continue
        const host = normalizeHost(entry)
        if (!host || isIP(host)) continue
        try {
            out.set(host, (await lookup(host, { all: true })).map((r) => r.address))
        } catch {
            out.set(host, [])
        }
    }
    return out
}

// Helpers -------------------------------------------------------------------

function nonBlank(v) {
    return typeof v === 'string' && v.trim() !== ''
}

function toDateString(today) {
    if (today instanceof Date) return today.toISOString().slice(0, 10)
    return String(today)
}

function validPastOrToday(value, todayStr) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const [y, m, d] = value.split('-').map(Number)
    const dt = new Date(Date.UTC(y, m - 1, d))
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false
    return value <= todayStr
}
