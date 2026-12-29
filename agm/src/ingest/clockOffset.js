// Clock_Offset (device minus host) for a room (Requirements 24.7, 24.8, 24.9).
// The caller invokes sample() only for a caught-up poll (end of file reached, at most 20 segments read).

/**
 * @param {Object} o
 * @param {number} [o.fixedSec]               fixed offset in seconds; absent means estimate
 * @param {number} o.samples                  clockSamples: how many recent samples to keep
 * @param {number} o.writeLatencySec          assumed minimum write latency
 * @param {number} o.maxPlausibleOffsetSec    estimate is uncertain beyond this magnitude
 */
export function createClockOffset({ fixedSec, samples, writeLatencySec, maxPlausibleOffsetSec }) {
    const fixed = typeof fixedSec === 'number' && Number.isFinite(fixedSec)
    const size = Math.max(1, Math.floor(samples) || 1)
    const latencyMs = (Number.isFinite(writeLatencySec) ? writeLatencySec : 0) * 1000
    const maxMs = maxPlausibleOffsetSec * 1000
    /** @type {number[]} */
    const window = []

    return {
        /** Records endMs - readAtMs for the newest segment of a caught-up poll. */
        sample(endMs, readAtMs) {
            if (fixed) return
            const v = endMs - readAtMs
            if (!Number.isFinite(v)) return
            window.push(v)
            if (window.length > size) window.shift()
        },
        /** @returns {{offsetMs:number, certain:boolean}} */
        current() {
            if (fixed) return { offsetMs: fixedSec * 1000, certain: true }
            if (window.length === 0) return { offsetMs: 0, certain: false }
            const offsetMs = Math.max(...window) + latencyMs
            const certain = window.length >= size && Math.abs(offsetMs) <= maxMs
            return { offsetMs, certain }
        },
        /** Converts device time to host time. */
        adjust(ms) {
            return ms - this.current().offsetMs
        },
    }
}
