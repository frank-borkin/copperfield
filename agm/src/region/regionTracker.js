/**
 * Region confirmation (Requirements 37.3, 37.4, 37.7). Pure.
 *
 * @typedef {{ run:number, lastSampleMs:number|null, occludedSinceMs:number|null, prolongedLogged:boolean }} RegionTrackState
 * @typedef {{ tMs:number, changed:boolean, steady:boolean, occluded:boolean, suspended:boolean }} RegionSample
 */

/** @returns {RegionTrackState} */
export function createRegionTrackState() {
    return { run: 0, lastSampleMs: null, occludedSinceMs: null, prolongedLogged: false }
}

/**
 * @param {RegionTrackState} state
 * @param {RegionSample} sample
 * @param {{ confirmationCount:number, frameIntervalSec:number, occlusion:{maxOccludedSec:number} }} cfg
 * @returns {{ state: RegionTrackState, confirmed: boolean, prolongedOcclusion: boolean }}
 */
export function stepRegion(state, sample, cfg) {
    const prev = state || createRegionTrackState()
    const { tMs } = sample

    const gap =
        prev.lastSampleMs !== null && tMs - prev.lastSampleMs > 1.5 * cfg.frameIntervalSec * 1000

    const counts = sample.changed && sample.steady && !sample.occluded && !sample.suspended
    const run = counts && !gap ? prev.run + 1 : counts ? 1 : 0

    // Occlusion episode tracking.
    let occludedSinceMs = null
    let prolongedLogged = false
    let prolongedOcclusion = false
    if (sample.occluded) {
        occludedSinceMs = prev.occludedSinceMs ?? tMs
        prolongedLogged = prev.prolongedLogged
        if (!prolongedLogged && tMs - occludedSinceMs > cfg.occlusion.maxOccludedSec * 1000) {
            prolongedOcclusion = true
            prolongedLogged = true
        }
    }

    return {
        state: { run, lastSampleMs: tMs, occludedSinceMs, prolongedLogged },
        confirmed: run >= cfg.confirmationCount,
        prolongedOcclusion,
    }
}
