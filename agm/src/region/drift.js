/**
 * Camera drift detection (Requirements 38.1, 38.2, 38.4, 38.5, 38.6).
 * `driftMetrics`, `exceedsDrift` and `stepDrift` are pure. `createDriftMonitor` is the
 * thin stateful wrapper that logs and alerts.
 *
 * Images are 160 px wide luma: `{ w, h, luma: Uint8Array }`. A reference patch also
 * carries its top-left position in that image: `{ x, y, w, h, luma }`.
 */

export const ANALYSIS_WIDTH = 160
/** Search window radius as a fraction of the frame width. */
export const SEARCH_FRACTION = 0.08

function patchStats(luma, w, h, ox, oy, pw, ph) {
    let sum = 0
    for (let y = 0; y < ph; y++) {
        const row = (oy + y) * w + ox
        for (let x = 0; x < pw; x++) sum += luma[row + x]
    }
    return sum / (pw * ph)
}

/** Variance of the 4-neighbour Laplacian over the interior of a patch. */
function laplacianVariance(luma, stride, ox, oy, pw, ph) {
    if (pw < 3 || ph < 3) return 0
    let sum = 0
    let sumSq = 0
    let n = 0
    for (let y = 1; y < ph - 1; y++) {
        for (let x = 1; x < pw - 1; x++) {
            const i = (oy + y) * stride + ox + x
            const l = luma[i - 1] + luma[i + 1] + luma[i - stride] + luma[i + stride] - 4 * luma[i]
            sum += l
            sumSq += l * l
            n++
        }
    }
    const mean = sum / n
    return sumSq / n - mean * mean
}

/**
 * @param {{x:number,y:number,w:number,h:number,luma:Uint8Array}} refPatch
 * @param {{w:number,h:number,luma:Uint8Array}} curLuma
 * @param {object} [cfg] unused; kept for the design signature
 * @returns {{ shiftFraction:number, correlation:number, lumaDelta:number, sharpnessRatio:number }}
 */
export function driftMetrics(refPatch, curLuma, cfg) { // eslint-disable-line no-unused-vars
    const { w: pw, h: ph } = refPatch
    const { w, h } = curLuma
    if (refPatch.luma.length !== pw * ph || curLuma.luma.length !== w * h) {
        throw new Error('driftMetrics needs luma arrays of w*h entries')
    }
    if (pw > w || ph > h) throw new Error('reference patch is larger than the frame')
    const radius = Math.round(w * SEARCH_FRACTION)

    const refMean = patchStats(refPatch.luma, pw, ph, 0, 0, pw, ph)
    let refVar = 0
    for (let i = 0; i < refPatch.luma.length; i++) refVar += (refPatch.luma[i] - refMean) ** 2

    let best = { corr: -Infinity, dx: 0, dy: 0 }
    for (let dy = -radius; dy <= radius; dy++) {
        const oy = refPatch.y + dy
        if (oy < 0 || oy + ph > h) continue
        for (let dx = -radius; dx <= radius; dx++) {
            const ox = refPatch.x + dx
            if (ox < 0 || ox + pw > w) continue
            const curMean = patchStats(curLuma.luma, w, h, ox, oy, pw, ph)
            let cross = 0
            let curVar = 0
            for (let y = 0; y < ph; y++) {
                const cRow = (oy + y) * w + ox
                const rRow = y * pw
                for (let x = 0; x < pw; x++) {
                    const c = curLuma.luma[cRow + x] - curMean
                    cross += c * (refPatch.luma[rRow + x] - refMean)
                    curVar += c * c
                }
            }
            const denom = Math.sqrt(refVar * curVar)
            const corr = denom === 0 ? 0 : cross / denom
            // Strictly greater, so on a tie the first offset wins; prefer the smaller shift.
            const closer = Math.hypot(dx, dy) < Math.hypot(best.dx, best.dy)
            if (corr > best.corr + 1e-12 || (Math.abs(corr - best.corr) <= 1e-12 && closer)) best = { corr, dx, dy }
        }
    }
    if (best.corr === -Infinity) best = { corr: 0, dx: 0, dy: 0 }

    const ox = refPatch.x + best.dx
    const oy = refPatch.y + best.dy
    const curMean = patchStats(curLuma.luma, w, h, Math.max(0, ox), Math.max(0, oy), pw, ph)
    const refSharp = laplacianVariance(refPatch.luma, pw, 0, 0, pw, ph)
    const curSharp = laplacianVariance(curLuma.luma, w, Math.max(0, ox), Math.max(0, oy), pw, ph)
    return {
        shiftFraction: Math.hypot(best.dx, best.dy) / w,
        correlation: best.corr,
        lumaDelta: Math.abs(curMean - refMean) / 255,
        sharpnessRatio: refSharp === 0 ? 1 : curSharp / refSharp,
    }
}

/**
 * @param {{shiftFraction:number,correlation:number,lumaDelta:number,sharpnessRatio:number}} m
 * @param {{drift:{shiftFraction:number,minCorrelation:number,lumaDelta:number,sharpnessRatio:number}}} cfg
 */
export function exceedsDrift(m, cfg) {
    const d = cfg.drift
    return m.shiftFraction > d.shiftFraction || m.correlation < d.minCorrelation || m.lumaDelta > d.lumaDelta || m.sharpnessRatio < d.sharpnessRatio
}

/** @returns {{ drifting:boolean, run:number, clearRun:number, overridden:boolean }} */
export function createDriftState() {
    return { drifting: false, run: 0, clearRun: 0, overridden: false }
}

/**
 * @param {{drifting:boolean,run:number,clearRun:number,overridden:boolean}} state
 * @param {boolean} exceeds
 * @param {null|'recalibrated'|'override'} event
 * @param {{drift:{confirmSamples:number,clearSamples:number}}} cfg
 * @returns {{ state: object, emit: null|'detected'|'cleared_auto'|'cleared_recalibrated'|'override' }}
 */
export function stepDrift(state, exceeds, event, cfg) {
    const s = state || createDriftState()
    const { confirmSamples, clearSamples } = cfg.drift

    if (event === 'recalibrated') {
        return { state: createDriftState(), emit: s.drifting ? 'cleared_recalibrated' : null }
    }
    if (event === 'override') {
        if (!s.drifting) return { state: { ...s }, emit: null }
        return { state: { drifting: false, run: 0, clearRun: 0, overridden: true }, emit: 'override' }
    }

    if (s.overridden) {
        const clearRun = exceeds ? 0 : s.clearRun + 1
        if (clearRun >= clearSamples) return { state: createDriftState(), emit: null }
        return { state: { drifting: false, run: 0, clearRun, overridden: true }, emit: null }
    }

    if (s.drifting) {
        const clearRun = exceeds ? 0 : s.clearRun + 1
        if (clearRun >= clearSamples) return { state: createDriftState(), emit: 'cleared_auto' }
        return { state: { ...s, clearRun }, emit: null }
    }

    const run = exceeds ? s.run + 1 : 0
    if (run >= confirmSamples) return { state: { drifting: true, run: 0, clearRun: 0, overridden: false }, emit: 'detected' }
    return { state: { drifting: false, run, clearRun: 0, overridden: false }, emit: null }
}

const fmt = (m) =>
    `shift=${m.shiftFraction.toFixed(4)} corr=${m.correlation.toFixed(3)} luma=${m.lumaDelta.toFixed(3)} sharp=${m.sharpnessRatio.toFixed(3)}`

/**
 * Per-instance drift monitor.
 * @param {object} o
 * @param {{drift: object}} o.cfg
 * @param {{write: Function}} o.decisionLog
 * @param {{current: (instance:number) => string|null}} o.sessions
 * @param {(kind:string, instance:number, detail?:string) => void} o.notifyOperator
 * @param {(instance:number) => ({x:number,y:number,w:number,h:number,luma:Uint8Array}|null)} o.getReference
 *        Returns the active Calibration's Drift_Reference_Area patch, or null when none is set.
 */
export function createDriftMonitor({ cfg, decisionLog, sessions, notifyOperator, getReference, logger = console, clock = Date.now }) {
    const states = new Map()

    function writeRow(instance, reasonCategory, reason, operator) {
        const sessionId = sessions.current(instance)
        if (sessionId === null || sessionId === undefined) return
        const row = { kind: 'region_drift', reasonCategory, reason, sessionId, instance, ts: clock() }
        if (operator) row.operator = operator
        try {
            decisionLog.write(row)
        } catch (err) {
            logger.error?.('drift monitor could not write the Decision_Log', err)
        }
    }

    function apply(instance, exceeds, event, metrics, operator) {
        const r = stepDrift(states.get(instance), exceeds, event, cfg)
        states.set(instance, r.state)
        if (r.emit) {
            const detail = metrics ? fmt(metrics) : r.emit
            writeRow(instance, r.emit, detail, r.emit === 'override' ? operator : undefined)
            if (r.emit === 'detected') {
                try {
                    notifyOperator('region_drift', instance, detail)
                } catch (err) {
                    logger.error?.('drift monitor could not notify the Operator', err)
                }
            }
        }
        return r.emit
    }

    return {
        /** Check one 160 px luma Frame image. Returns `{ drifting, metrics, emit }`; metrics null with no reference. */
        check(instance, curLuma) {
            const ref = getReference(instance)
            if (!ref) return { drifting: this.isDrifting(instance), metrics: null, emit: null }
            const metrics = driftMetrics(ref, curLuma, cfg)
            const emit = apply(instance, exceedsDrift(metrics, cfg), null, metrics)
            return { drifting: this.isDrifting(instance), metrics, emit }
        },
        /** A Calibration was saved: clear at once (Requirement 38.4). */
        recalibrated(instance) {
            return apply(instance, false, 'recalibrated', null)
        },
        /** The Operator resumes Region decisions (Requirement 38.5). */
        override(instance, operator) {
            return apply(instance, false, 'override', null, operator)
        },
        isDrifting(instance) {
            return Boolean(states.get(instance)?.drifting)
        },
    }
}
