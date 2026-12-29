/**
 * Pure Calibration validation (Requirements 34.3, 34.6, 34.7, 35.4, 35.5).
 *
 * validateCalibration(cal, { tickItems, cfg, now, load }) returns
 * `{ ok, issues: [{ region, code, message }] }`. `region` is the Region name (or id when
 * unnamed) and null for file-level issues. `errors` lists the issue messages, so the result
 * also satisfies region/availability.js.
 *
 * Load-time checks (missing_reference_file, hash_mismatch, frame_aspect_mismatch) run only
 * when `load` is given: `{ baseDir, files: { exists(path), sha256(path) }, liveFrame: { width, height } }`.
 * The tool's save path omits `load`.
 */

import { check } from './schema.js'

export const GRID = 128
const EPS = 1e-9
const ASPECT_TOLERANCE = 0.01

const inUnit = (v) => v >= -EPS && v <= 1 + EPS

function tickItemSet(tickItems) {
    if (tickItems instanceof Set) return tickItems
    if (Array.isArray(tickItems)) return new Set(tickItems)
    if (tickItems && typeof tickItems === 'object') return new Set(Object.keys(tickItems))
    return new Set()
}

function setting(cfg, key, fallback) {
    const v = cfg?.[key] ?? cfg?.regionVision?.[key]
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function vertices(region) {
    if (region.rect) {
        const { x, y, w, h } = region.rect
        return [
            [x, y],
            [x + w, y],
            [x + w, y + h],
            [x, y + h],
        ]
    }
    return region.polygon
}

function polygonArea(pts) {
    let a = 0
    for (let i = 0; i < pts.length; i++) {
        const [x1, y1] = pts[i]
        const [x2, y2] = pts[(i + 1) % pts.length]
        a += x1 * y2 - x2 * y1
    }
    return Math.abs(a) / 2
}

function orient(a, b, c) {
    const v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    return Math.abs(v) < 1e-12 ? 0 : v > 0 ? 1 : -1
}

function onSegment(a, b, p) {
    return Math.min(a[0], b[0]) - EPS <= p[0] && p[0] <= Math.max(a[0], b[0]) + EPS && Math.min(a[1], b[1]) - EPS <= p[1] && p[1] <= Math.max(a[1], b[1]) + EPS
}

function segmentsIntersect(p1, p2, p3, p4) {
    const o1 = orient(p1, p2, p3)
    const o2 = orient(p1, p2, p4)
    const o3 = orient(p3, p4, p1)
    const o4 = orient(p3, p4, p2)
    if (o1 !== o2 && o3 !== o4) return true
    if (o1 === 0 && onSegment(p1, p2, p3)) return true
    if (o2 === 0 && onSegment(p1, p2, p4)) return true
    if (o3 === 0 && onSegment(p3, p4, p1)) return true
    if (o4 === 0 && onSegment(p3, p4, p2)) return true
    return false
}

/** True when two non-adjacent edges of the polygon cross or touch. */
function selfIntersects(pts) {
    const n = pts.length
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            if (j === i + 1 || (i === 0 && j === n - 1)) continue
            if (segmentsIntersect(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) return true
        }
    }
    return false
}

function pointInPolygon(x, y, pts) {
    let inside = false
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i]
        const [xj, yj] = pts[j]
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
    return inside
}

/** Rasterise a Region on the GRID by GRID raster, sampling cell centres. Returns a Uint8Array. */
export function rasterise(region) {
    const mask = new Uint8Array(GRID * GRID)
    if (region.rect) {
        const { x, y, w, h } = region.rect
        for (let r = 0; r < GRID; r++) {
            const cy = (r + 0.5) / GRID
            if (cy < y || cy >= y + h) continue
            for (let c = 0; c < GRID; c++) {
                const cx = (c + 0.5) / GRID
                if (cx >= x && cx < x + w) mask[r * GRID + c] = 1
            }
        }
        return mask
    }
    const pts = region.polygon
    for (let r = 0; r < GRID; r++) {
        const cy = (r + 0.5) / GRID
        for (let c = 0; c < GRID; c++) {
            if (pointInPolygon((c + 0.5) / GRID, cy, pts)) mask[r * GRID + c] = 1
        }
    }
    return mask
}

function joinPath(base, rel) {
    if (!base) return rel
    return base.replace(/\/+$/, '') + '/' + String(rel).replace(/^\/+/, '')
}

export function validateCalibration(cal, { tickItems, cfg, now, load } = {}) {
    void now
    const issues = []
    const add = (region, code, message) => issues.push({ region: region ?? null, code, message })

    const schemaErrors = check(cal)
    if (schemaErrors.length) {
        for (const e of schemaErrors) add(null, 'schema', e)
        return finish(issues)
    }

    const minSize = setting(cfg, 'minRegionSize', 0.02)
    const allowance = setting(cfg, 'overlapAllowance', 0)
    const known = tickItemSet(tickItems)

    const seenNames = new Set()
    const rasters = [] // { label, mask, count }

    for (const region of cal.regions) {
        const label = region.name || region.id
        if (seenNames.has(region.name)) add(label, 'duplicate_name', `Region name "${region.name}" is used more than once`)
        seenNames.add(region.name)

        const pts = vertices(region)
        let geometryOk = true

        const inRange = region.rect ? pts.every(([x, y]) => inUnit(x) && inUnit(y)) && [region.rect.x, region.rect.y, region.rect.w, region.rect.h].every((v) => v >= -EPS) : pts.every(([x, y]) => inUnit(x) && inUnit(y))
        if (!inRange) {
            add(label, 'coord_out_of_range', 'coordinates must lie in [0, 1] and the Region must stay inside the frame')
            geometryOk = false
        }

        if (region.polygon) {
            if (polygonArea(pts) < 1e-9) {
                add(label, 'degenerate_polygon', 'polygon has no area')
                geometryOk = false
            } else if (selfIntersects(pts)) {
                add(label, 'self_intersecting', 'polygon edges cross')
                geometryOk = false
            }
        } else if (region.rect.w <= 0 || region.rect.h <= 0) {
            // A zero-size rectangle is reported as too small below.
        }

        const xs = pts.map((p) => p[0])
        const ys = pts.map((p) => p[1])
        const bw = Math.max(...xs) - Math.min(...xs)
        const bh = Math.max(...ys) - Math.min(...ys)
        if (bw < minSize || bh < minSize) {
            add(label, 'too_small', `bounding box must be at least ${minSize} of the frame width and height`)
        }

        if (region.tickItem !== undefined && !known.has(region.tickItem)) {
            add(label, 'unknown_tick_item', `Tick_Item "${region.tickItem}" is not in the Game_Config`)
        }

        const stateNames = new Set((region.states || []).map((s) => s.name))
        if (region.initialState !== undefined && !stateNames.has(region.initialState)) {
            add(label, 'unknown_state', `initialState "${region.initialState}" is not one of the Region's states`)
        }

        if (geometryOk) {
            const mask = rasterise(region)
            let count = 0
            for (let i = 0; i < mask.length; i++) count += mask[i]
            rasters.push({ label, mask, count })
        }

        if (load) {
            for (const s of region.states || []) {
                if (!s.reference || s.reference.expired) continue
                checkReferenceFile(s.reference, label, load, add)
            }
        }
    }

    for (let i = 0; i < rasters.length; i++) {
        for (let j = i + 1; j < rasters.length; j++) {
            const a = rasters[i]
            const b = rasters[j]
            const smaller = Math.min(a.count, b.count)
            if (smaller === 0) continue
            let shared = 0
            for (let k = 0; k < a.mask.length; k++) shared += a.mask[k] & b.mask[k]
            if (shared / smaller > allowance + EPS) {
                add(a.label, 'overlap', `overlaps Region "${b.label}"`)
            }
        }
    }

    if (load) {
        if (cal.driftReference?.image && !cal.driftReference.expired) checkReferenceFile(cal.driftReference, null, load, add)
        const live = load.liveFrame
        if (live && live.width > 0 && live.height > 0) {
            const calAspect = cal.frame.width / cal.frame.height
            const liveAspect = live.width / live.height
            if (Math.abs(calAspect / liveAspect - 1) > ASPECT_TOLERANCE) {
                add(null, 'frame_aspect_mismatch', `calibration aspect ${calAspect.toFixed(3)} differs from live frame ${liveAspect.toFixed(3)} by more than 1%`)
            }
        }
    }

    return finish(issues)
}

function checkReferenceFile(ref, region, load, add) {
    const path = joinPath(load.baseDir, ref.image)
    const files = load.files
    if (!files || !files.exists(path)) {
        add(region, 'missing_reference_file', `reference file ${ref.image} is missing`)
        return
    }
    if (ref.sha256 && files.sha256(path) !== ref.sha256) {
        add(region, 'hash_mismatch', `reference file ${ref.image} does not match its recorded hash`)
    }
}

function finish(issues) {
    return { ok: issues.length === 0, issues, errors: issues.map((i) => i.message) }
}
