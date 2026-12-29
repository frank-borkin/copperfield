// Local change detection for Region_Vision (Requirements 36.1, 36.5). Pure: no I/O, no clock.
/**
 * @typedef {{ w: number, h: number, luma: Uint8Array, rgb?: Uint8Array }} Canvas
 * @typedef {(a: Canvas, b: Canvas, mask: Uint8Array, cfg: { pixelDelta: number }) => { changedFraction: number }} RegionComparator
 */

/** 3 by 3 box blur with edge clamping, returning floats. */
function boxBlur(luma, w, h) {
    const out = new Float32Array(w * h)
    for (let y = 0; y < h; y++) {
        const y0 = Math.max(0, y - 1)
        const y1 = Math.min(h - 1, y + 1)
        for (let x = 0; x < w; x++) {
            const x0 = Math.max(0, x - 1)
            const x1 = Math.min(w - 1, x + 1)
            let sum = 0
            let n = 0
            for (let yy = y0; yy <= y1; yy++) {
                for (let xx = x0; xx <= x1; xx++) {
                    sum += luma[yy * w + xx]
                    n++
                }
            }
            out[y * w + x] = sum / n
        }
    }
    return out
}

function maskedMean(values, mask) {
    let sum = 0
    let n = 0
    for (let i = 0; i < mask.length; i++) {
        if (mask[i]) {
            sum += values[i]
            n++
        }
    }
    return n === 0 ? 0 : sum / n
}

/**
 * Default comparator. Blurs both canvases, subtracts each canvas's masked mean
 * luma, and returns the share of masked pixels whose absolute difference
 * exceeds `cfg.pixelDelta`. A uniform brightness offset therefore has no effect.
 * @type {RegionComparator}
 */
export function pixelDiffCompare(a, b, mask, cfg) {
    if (!a || !b || a.w !== b.w || a.h !== b.h) {
        throw new Error('pixelDiffCompare needs two canvases of the same size')
    }
    const size = a.w * a.h
    if (!mask || mask.length !== size || a.luma.length !== size || b.luma.length !== size) {
        throw new Error('pixelDiffCompare needs a mask and luma arrays of w*h entries')
    }
    let masked = 0
    for (let i = 0; i < size; i++) if (mask[i]) masked++
    if (masked === 0) return { changedFraction: 0 }
    const la = boxBlur(a.luma, a.w, a.h)
    const lb = boxBlur(b.luma, b.w, b.h)
    const ma = maskedMean(la, mask)
    const mb = maskedMean(lb, mask)
    let changed = 0
    for (let i = 0; i < size; i++) {
        if (mask[i] && Math.abs(la[i] - ma - (lb[i] - mb)) > cfg.pixelDelta) changed++
    }
    return { changedFraction: changed / masked }
}

const comparators = new Map([['pixelDiff', pixelDiffCompare]])

/** Register a comparator under a name so another method can replace the default. */
export function registerComparator(name, fn) {
    if (typeof name !== 'string' || name === '') throw new Error('Comparator name must be a non-empty string')
    if (typeof fn !== 'function') throw new Error(`Comparator ${name} must be a function`)
    comparators.set(name, fn)
}

/** @returns {RegionComparator} */
export function getComparator(name = 'pixelDiff') {
    const fn = comparators.get(name)
    if (!fn) throw new Error(`Unknown region comparator: ${String(name)}`)
    return fn
}
