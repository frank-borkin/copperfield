/**
 * Calibration JSON schema: serialise and parse (Requirements 34.1 to 34.5, 39.1).
 * Parsing checks structure and required fields only. Ranges, overlaps and Tick_Item
 * ids are checked by calibration/validate.js.
 */

export const SCHEMA_VERSION = 1

const REQUIRED_STRINGS = ['version', 'game', 'camera', 'capturedAt', 'author']

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const isStr = (v) => typeof v === 'string' && v.length > 0

/** `v` plus a zero-padded counter, for example `v0003`. */
export function versionId(n) {
    return 'v' + String(n).padStart(4, '0')
}

export function versionNumber(id) {
    const m = /^v(\d+)$/.exec(String(id))
    return m ? Number(m[1]) : null
}

function checkRect(r, path, errors) {
    if (!isObj(r) || !['x', 'y', 'w', 'h'].every((k) => isNum(r[k]))) {
        errors.push(`${path}: rect needs numeric x, y, w and h`)
        return false
    }
    return true
}

function checkPolygon(p, path, errors) {
    if (!Array.isArray(p) || p.length < 3 || !p.every((v) => Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]))) {
        errors.push(`${path}: polygon needs three or more [x, y] vertices`)
        return false
    }
    return true
}

function checkReference(ref, path, errors) {
    if (!isObj(ref) || !isStr(ref.image) || (ref.sha256 !== undefined && typeof ref.sha256 !== 'string')) {
        errors.push(`${path}: reference needs an image path and an optional sha256 string`)
    }
}

function checkRegion(region, i, errors) {
    const path = `regions[${i}]`
    if (!isObj(region)) {
        errors.push(`${path}: must be an object`)
        return
    }
    if (!isStr(region.id)) errors.push(`${path}.id: required`)
    if (!isStr(region.name)) errors.push(`${path}.name: required`)
    const hasRect = region.rect !== undefined
    const hasPoly = region.polygon !== undefined
    if (hasRect === hasPoly) errors.push(`${path}: exactly one of rect or polygon is required`)
    else if (hasRect) checkRect(region.rect, `${path}.rect`, errors)
    else checkPolygon(region.polygon, `${path}.polygon`, errors)
    if (region.tickItem !== undefined && typeof region.tickItem !== 'string') errors.push(`${path}.tickItem: must be a string`)
    if (region.initialState !== undefined && typeof region.initialState !== 'string') errors.push(`${path}.initialState: must be a string`)
    if (region.states !== undefined) {
        if (!Array.isArray(region.states)) {
            errors.push(`${path}.states: must be an array`)
            return
        }
        region.states.forEach((s, j) => {
            const sp = `${path}.states[${j}]`
            if (!isObj(s) || !isStr(s.name)) {
                errors.push(`${sp}.name: required`)
                return
            }
            if (s.reference !== undefined) checkReference(s.reference, `${sp}.reference`, errors)
        })
    }
}

/** Structural check. Returns a list of error strings, empty when the object is well formed. */
export function check(cal) {
    const errors = []
    if (!isObj(cal)) return ['calibration must be an object']
    if (cal.schema !== SCHEMA_VERSION) errors.push(`schema: must be ${SCHEMA_VERSION}`)
    for (const k of REQUIRED_STRINGS) {
        if (!isStr(cal[k])) errors.push(`${k}: required`)
    }
    if (isStr(cal.version) && versionNumber(cal.version) === null) errors.push('version: must look like v0001')
    if (cal.previousVersion !== undefined && cal.previousVersion !== null && !isStr(cal.previousVersion)) {
        errors.push('previousVersion: must be a string or null')
    }
    if (cal.instanceId !== undefined && !(Number.isInteger(cal.instanceId) || isStr(cal.instanceId))) {
        errors.push('instanceId: must be an integer or string')
    }
    if (!isObj(cal.frame) || !isNum(cal.frame.width) || !isNum(cal.frame.height) || cal.frame.width <= 0 || cal.frame.height <= 0) {
        errors.push('frame: needs positive width and height')
    }
    if (cal.driftReference !== undefined && cal.driftReference !== null) {
        const d = cal.driftReference
        if (!isObj(d)) errors.push('driftReference: must be an object')
        else {
            checkRect(d.rect, 'driftReference.rect', errors)
            if (d.image !== undefined) checkReference(d, 'driftReference', errors)
        }
    }
    if (!Array.isArray(cal.regions)) errors.push('regions: must be an array')
    else cal.regions.forEach((r, i) => checkRegion(r, i, errors))
    return errors
}

/** Serialise a Calibration to pretty-printed JSON. Throws when the object is malformed. */
export function serialise(cal) {
    const errors = check(cal)
    if (errors.length) throw new Error('invalid calibration: ' + errors.join('; '))
    return JSON.stringify(cal, null, 4) + '\n'
}

/** Parse JSON text. Returns `{ ok: true, calibration }` or `{ ok: false, errors }`. */
export function parse(text) {
    let obj
    try {
        obj = typeof text === 'string' ? JSON.parse(text) : text
    } catch (e) {
        return { ok: false, errors: ['invalid JSON: ' + e.message] }
    }
    const errors = check(obj)
    return errors.length ? { ok: false, errors } : { ok: true, calibration: obj }
}
