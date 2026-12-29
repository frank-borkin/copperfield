/**
 * Region_Vision availability and image policy (pure). Requirements 39.3, 39.4, 39.5, 39.7, 40.1.
 */

const DAY_MS = 86400000

function validationFailed(validation) {
    if (validation == null) return false
    if (validation.ok === false || validation.valid === false) return true
    return Array.isArray(validation.errors) && validation.errors.length > 0
}

function isStale(calibration, cfg, nowMs) {
    const days = cfg?.staleCalibrationDays
    if (!calibration || !Number.isFinite(days) || !Number.isFinite(nowMs)) return false
    const at = Date.parse(calibration.capturedAt)
    return Number.isFinite(at) && nowMs - at > days * DAY_MS
}

/**
 * @returns {{ active:boolean, reason:'ok'|'disabled'|'text_only'|'no_calibration'|'calibration_invalid'|'missing_required_tick_item'|'drift',
 *             missing: string[], stale:boolean }}
 */
export function regionAvailability({ cfg, decisionMode, calibration, validation, requiredItems, drifting, nowMs }) {
    const out = (active, reason, missing = [], stale = false) => ({ active, reason, missing, stale })

    if (!cfg || cfg.enabled !== true) return out(false, 'disabled')
    if (decisionMode === 'text-only') return out(false, 'text_only')
    if (!calibration) return out(false, 'no_calibration')
    if (validationFailed(validation)) return out(false, 'calibration_invalid')

    const mapped = new Set(
        (Array.isArray(calibration.regions) ? calibration.regions : [])
            .map((r) => r?.tickItem)
            .filter((t) => typeof t === 'string')
    )
    const missing = [...new Set(Array.isArray(requiredItems) ? requiredItems : [])].filter((t) => !mapped.has(t))
    const stale = isStale(calibration, cfg, nowMs)
    if (missing.length) return out(false, 'missing_required_tick_item', missing, stale)
    if (drifting) return out(false, 'drift', [], stale)
    return out(true, 'ok', [], stale)
}

/** @returns {{ crops:boolean, frames:boolean }} which image kinds a model request may carry */
export function imagePolicy(avail, cfg) {
    const reason = avail?.reason
    if (reason === 'disabled') return { crops: false, frames: true }
    if (reason === 'text_only') return { crops: false, frames: false }
    if (reason === 'ok') return { crops: true, frames: cfg?.fullFrames === true }
    if (reason === 'drift') return { crops: false, frames: cfg?.fullFrames === true }
    // no_calibration, calibration_invalid, missing_required_tick_item
    return { crops: false, frames: (cfg?.whenUnavailable ?? 'full-frames') === 'full-frames' }
}

/**
 * Plan the `region_state` rows to write, at most one per kind per session.
 * @param {{ avail: object, sessionId: string, written?: Set<string> }} args
 *   `written` holds keys already written for the session and is updated in place.
 * @returns {{ state: 'no_calibration'|'stale_calibration'|'missing_required_tick_item', missing?: string[], alert: boolean }[]}
 */
export function planRegionStateRows({ avail, sessionId, written = new Set() }) {
    const rows = []
    const add = (state, extra = {}) => {
        const key = `${sessionId}:${state}`
        if (written.has(key)) return
        written.add(key)
        rows.push({ state, ...extra, alert: state !== 'no_calibration' })
    }
    if (avail.reason === 'no_calibration') add('no_calibration')
    if (avail.reason === 'missing_required_tick_item') add('missing_required_tick_item', { missing: avail.missing })
    if (avail.stale) add('stale_calibration')
    return rows
}
