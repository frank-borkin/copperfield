/**
 * Region_Crop builder (Requirements 36.2, 36.3, 40.1, 40.3, 40.7).
 *
 * For each forwarded Region it extracts the bounding box from the full-resolution Frame,
 * sets pixels outside a polygon to neutral grey, passes the masked crop through the face
 * blur stage when `faceBlur` is on, encodes JPEG, and labels it with the Region name, the
 * Tick_Item and the reason. A crop whose blur fails is dropped, never sent unblurred.
 * `maxCrops` bounds the count, ordered `both`, `region_change`, `transcript_evidence`.
 *
 * The result holds only `{ id, region, tickItem?, reason, mime, bytes }`. It has no
 * Reference_Image and no Calibration object.
 */
import { randomUUID } from 'node:crypto'
import { blurFrames } from '../selection.js'
import { loadSharp, regionBox, regionMask, NEUTRAL_GREY } from './imaging.js'

const REASON_ORDER = { both: 0, region_change: 1, transcript_evidence: 2 }

/**
 * Full-resolution JPEG crop of the Region's bounding box with pixels outside a polygon
 * set to grey. A rectangle Region is returned unmasked.
 * @param {{ sharp?: Function, quality?: number }} [deps]
 * @returns {(bytes: Buffer|Uint8Array, region: object) => Promise<Buffer>}
 */
export function createMaskedExtractor(deps = {}) {
    const quality = deps.quality ?? 90
    return async function extractMasked(bytes, region) {
        const sharp = deps.sharp ?? (await loadSharp())
        const meta = await sharp(bytes).metadata()
        const W = meta.width
        const H = meta.height
        if (!W || !H) throw new Error('unreadable frame')
        const box = regionBox(region, W, H)
        if (region.rect) return sharp(bytes).extract(box).jpeg({ quality }).toBuffer()
        const { data, info } = await sharp(bytes)
            .extract(box)
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })
        const mask = regionMask(region, box, W, H, info.width, info.height)
        for (let i = 0; i < mask.length; i++) {
            if (!mask[i]) data[i * 3] = data[i * 3 + 1] = data[i * 3 + 2] = NEUTRAL_GREY
        }
        return sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
            .jpeg({ quality })
            .toBuffer()
    }
}

/**
 * @param {{
 *   maxCrops: number,
 *   faceBlur?: boolean,
 *   blur?: { provider: object, applyBlur: Function, onFailure?: Function },
 *   extract?: (bytes: Buffer|Uint8Array, region: object) => Promise<Buffer>,
 *   sharp?: Function,
 *   newId?: () => string,
 *   onFailure?: (info: { region: string, stage: 'extract'|'blur' }, err: Error) => void,
 * }} deps
 */
export function createCropBuilder(deps) {
    const extract = deps.extract ?? createMaskedExtractor({ sharp: deps.sharp })
    const newId = deps.newId ?? randomUUID
    const max = Math.max(0, Math.floor(deps.maxCrops ?? 0))

    function report(info, err) {
        try {
            deps.onFailure?.(info, err)
        } catch {
            // reporting must not let a crop through
        }
    }

    /**
     * @param {Buffer|Uint8Array} frameBytes  full-resolution Frame
     * @param {{ region:string, reason:'region_change'|'transcript_evidence'|'both' }[]} forward  from `planRegions`
     * @param {{ id:string, tickItem?:string, rect?:object, polygon?:number[][] }[]} regions
     * @returns {Promise<{ id:string, region:string, tickItem?:string, reason:string, mime:'image/jpeg', bytes:Buffer }[]>}
     */
    async function buildCrops(frameBytes, forward, regions) {
        if (max === 0 || !frameBytes || !Array.isArray(forward)) return []
        const byId = new Map((regions || []).map((r) => [r.id, r]))
        const ordered = forward
            .map((f, i) => ({ f, i }))
            .filter(({ f }) => byId.has(f.region) && f.reason in REASON_ORDER)
            .sort((a, b) => REASON_ORDER[a.f.reason] - REASON_ORDER[b.f.reason] || a.i - b.i)
            .map(({ f }) => f)

        const out = []
        for (const f of ordered) {
            if (out.length >= max) break
            const region = byId.get(f.region)
            let crop
            try {
                const bytes = await extract(frameBytes, region)
                if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new Error('empty crop')
                crop = { id: newId(), mime: 'image/jpeg', bytes }
            } catch (err) {
                report({ region: f.region, stage: 'extract' }, err)
                continue
            }
            if (deps.faceBlur) {
                if (!deps.blur) {
                    report({ region: f.region, stage: 'blur' }, new Error('no blur provider'))
                    continue
                }
                let failed = false
                const blurred = await blurFrames([crop], {
                    provider: deps.blur.provider,
                    applyBlur: deps.blur.applyBlur,
                    onFailure: (_frame, err) => {
                        failed = true
                        report({ region: f.region, stage: 'blur' }, err)
                    },
                })
                if (failed || blurred.length !== 1) continue
                crop = blurred[0]
            }
            const label = { id: crop.id, region: region.id }
            if (region.tickItem !== undefined) label.tickItem = region.tickItem
            out.push({ ...label, reason: f.reason, mime: 'image/jpeg', bytes: crop.bytes })
        }
        return out
    }

    return { buildCrops }
}
