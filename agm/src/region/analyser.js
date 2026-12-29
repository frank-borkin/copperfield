/**
 * Per-instance Region analyser (Requirements 36.1, 37.1, 37.3, 37.4, 37.7, 38.1, 38.3).
 *
 * Decodes one Frame, hands a 160 px luma image to the drift check, then compares each Region
 * with its baseline and the previous sample, classifies occlusion and steps the confirmation
 * tracker. Baselines, previous samples and tracker state live in memory only and are never
 * stored. After a confirmed change the Region is re-baselined, so one change cannot confirm twice.
 */
import { getComparator } from './comparator.js'
import { classifyOcclusion } from './occlusion.js'
import { createRegionTrackState, stepRegion } from './regionTracker.js'
import { regionBox } from './imaging.js'
import { ANALYSIS_WIDTH } from './drift.js'

const DEFAULT_FRAME_INTERVAL_SEC = 5

/** Box-average luma image `{ w, h, luma }` of a decoded Frame, `width` px wide. */
export function lumaImage(decoded, width = ANALYSIS_WIDTH) {
    const w = Math.max(1, Math.min(width, decoded.w))
    const h = Math.max(1, Math.round((decoded.h * w) / decoded.w))
    const luma = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) {
        const y0 = Math.floor((y * decoded.h) / h)
        const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * decoded.h) / h))
        for (let x = 0; x < w; x++) {
            const x0 = Math.floor((x * decoded.w) / w)
            const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * decoded.w) / w))
            let sum = 0
            let n = 0
            for (let yy = y0; yy < y1; yy++) {
                for (let xx = x0; xx < x1; xx++) {
                    const i = (yy * decoded.w + xx) * 3
                    sum += 0.299 * decoded.rgb[i] + 0.587 * decoded.rgb[i + 1] + 0.114 * decoded.rgb[i + 2]
                    n++
                }
            }
            luma[y * w + x] = Math.round(sum / n)
        }
    }
    return { w, h, luma }
}

/** Frame-normalised person boxes to the pixel grid of a Region canvas laid over `box`. */
function boxesToCanvas(boxes, box, decoded, canvas) {
    if (!Array.isArray(boxes)) return null
    const sx = canvas.w / box.width
    const sy = canvas.h / box.height
    return boxes.map((b) => ({
        x: (b.x * decoded.w - box.left) * sx,
        y: (b.y * decoded.h - box.top) * sy,
        w: b.w * decoded.w * sx,
        h: b.h * decoded.h * sy,
    }))
}

/**
 * @param {{
 *   imaging: { decodeFrame: Function, regionCanvas: Function },
 *   compare?: Function,
 *   personBoxes?: (frame: object, decoded: object) => Promise<{x:number,y:number,w:number,h:number}[]|null>,
 * }} deps  `personBoxes` returns Frame-normalised boxes, or null when no detector is available
 */
export function createRegionAnalyser(deps) {
    const compare = deps.compare ?? getComparator('pixelDiff')
    /** @type {Map<number, Map<string, {baseline:object|null, prev:object|null, track:object}>>} */
    const instances = new Map()

    const regionsOf = (instance) => {
        if (!instances.has(instance)) instances.set(instance, new Map())
        return instances.get(instance)
    }

    return {
        /** Forget every baseline of the instance, for example at a session change. */
        reset(instance) {
            instances.delete(instance)
        },

        /**
         * @param {{
         *   instance: number,
         *   frame: { id: string, bytes: Buffer, capturedAtMs?: number },
         *   regions: object[],
         *   cfg: object,                       // RegionVisionConfig
         *   nowMs: number,
         *   driftCheck?: (luma: {w:number,h:number,luma:Uint8Array}) => boolean,  // true while Camera_Drift exists
         * }} args
         * @returns {Promise<{ suspended: boolean, perRegion: Record<string, {changed:boolean, occluded:boolean, prolongedOcclusion:boolean, confirmed:boolean}> }>}
         */
        async analyse({ instance, frame, regions, cfg, nowMs, driftCheck }) {
            const decoded = await deps.imaging.decodeFrame(frame.bytes)
            const suspended = driftCheck ? Boolean(driftCheck(lumaImage(decoded))) : false
            const tMs = frame.capturedAtMs ?? nowMs
            const states = regionsOf(instance)
            const trackCfg = {
                confirmationCount: cfg.confirmationCount,
                frameIntervalSec: cfg.frameIntervalSec ?? DEFAULT_FRAME_INTERVAL_SEC,
                occlusion: cfg.occlusion,
            }
            const cmpCfg = { pixelDelta: cfg.pixelDelta }
            const perRegion = {}

            let people
            if (!suspended && deps.personBoxes) {
                try {
                    people = await deps.personBoxes(frame, decoded)
                } catch {
                    people = null // the colour signal alone applies
                }
            }

            for (const region of regions) {
                const st = states.get(region.id) ?? { baseline: null, prev: null, track: createRegionTrackState() }
                states.set(region.id, st)

                if (suspended) {
                    // Tracker steps are suspended during Camera_Drift (Requirement 38.3).
                    st.prev = null
                    const r = stepRegion(st.track, { tMs, changed: false, steady: false, occluded: false, suspended: true }, trackCfg)
                    st.track = r.state
                    perRegion[region.id] = { changed: false, occluded: false, prolongedOcclusion: false, confirmed: false }
                    continue
                }

                const canvas = await deps.imaging.regionCanvas(decoded, region)
                if (st.baseline && (st.baseline.w !== canvas.w || st.baseline.h !== canvas.h)) {
                    st.baseline = null // the frame size changed, so the old baseline no longer applies
                    st.prev = null
                }
                const box = regionBox(region, decoded.w, decoded.h)
                const boxes = boxesToCanvas(people, box, decoded, canvas)
                const occ = classifyOcclusion(
                    { regionMask: canvas.mask, personBoxes: boxes, cur: canvas, baseline: st.baseline ?? canvas },
                    cfg
                )

                let changed = false
                let steady = false
                if (!st.baseline) {
                    // The first sample without occlusion becomes the baseline.
                    if (!occ.occluded) st.baseline = canvas
                } else {
                    changed = compare(canvas, st.baseline, canvas.mask, cmpCfg).changedFraction >= cfg.changeThreshold
                    if (st.prev && st.prev.w === canvas.w && st.prev.h === canvas.h) {
                        steady = compare(canvas, st.prev, canvas.mask, cmpCfg).changedFraction < cfg.changeThreshold / 2
                    }
                }

                const r = stepRegion(st.track, { tMs, changed, steady, occluded: occ.occluded, suspended: false }, trackCfg)
                st.track = r.state
                if (r.confirmed) st.baseline = canvas // re-baseline after each confirmed change
                st.prev = canvas
                perRegion[region.id] = {
                    changed,
                    occluded: occ.occluded,
                    prolongedOcclusion: r.prolongedOcclusion,
                    confirmed: r.confirmed,
                }
            }
            return { suspended, perRegion }
        },
    }
}
