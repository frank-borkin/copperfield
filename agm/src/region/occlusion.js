// Occlusion check for a Region (Requirements 37.1, 37.2). Pure: no I/O, nothing is stored.
// A Region is occluded when a person box covers enough of it, or when the share of
// skin-coloured pixels rose enough compared with the baseline crop.

// YCbCr skin range (widely used heuristic).
const CB_MIN = 77
const CB_MAX = 127
const CR_MIN = 133
const CR_MAX = 173

/**
 * Share of masked pixels covered by at least one person box.
 * Boxes are `{ x, y, w, h }` in the same pixel grid as the mask (canvas coordinates).
 * @param {Uint8Array} mask  w*h, non-zero inside the Region
 * @param {number} w
 * @param {number} h
 * @param {Array<{x:number,y:number,w:number,h:number}>} boxes
 * @returns {number}
 */
function overlapShare (mask, w, h, boxes) {
  let masked = 0
  let covered = 0
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      if (!mask[py * w + px]) continue
      masked++
      const cx = px + 0.5
      const cy = py + 0.5
      for (const b of boxes) {
        if (cx >= b.x && cx < b.x + b.w && cy >= b.y && cy < b.y + b.h) {
          covered++
          break
        }
      }
    }
  }
  return masked === 0 ? 0 : covered / masked
}

/**
 * Fraction of masked pixels whose colour is in the skin range.
 * @param {{w:number,h:number,rgb:Uint8Array}} canvas
 * @param {Uint8Array} mask
 * @returns {number}
 */
export function skinFraction (canvas, mask) {
  const { w, h, rgb } = canvas
  let masked = 0
  let skin = 0
  const n = w * h
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue
    masked++
    const r = rgb[i * 3]
    const g = rgb[i * 3 + 1]
    const b = rgb[i * 3 + 2]
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
    if (cb >= CB_MIN && cb <= CB_MAX && cr >= CR_MIN && cr <= CR_MAX) skin++
  }
  return masked === 0 ? 0 : skin / masked
}

/**
 * @param {{ regionMask: Uint8Array,
 *           personBoxes: Array<{x:number,y:number,w:number,h:number}>|null,
 *           cur: {w:number,h:number,rgb:Uint8Array},
 *           baseline: {w:number,h:number,rgb:Uint8Array} }} input
 * @param {{ personOverlapFraction?: number, skinChangeFraction?: number,
 *           occlusion?: { personOverlapFraction: number, skinChangeFraction: number } }} cfg
 *   Either the `occlusion` block itself or an object holding it.
 * @returns {{ occluded: boolean, personOverlap: number|null, skinDelta: number }}
 */
export function classifyOcclusion ({ regionMask, personBoxes, cur, baseline }, cfg) {
  const oc = cfg && cfg.occlusion ? cfg.occlusion : cfg
  const personOverlap = Array.isArray(personBoxes)
    ? overlapShare(regionMask, cur.w, cur.h, personBoxes)
    : null
  const skinDelta = skinFraction(cur, regionMask) - skinFraction(baseline, regionMask)
  const byPerson = personOverlap !== null && personOverlap >= oc.personOverlapFraction
  const bySkin = skinDelta >= oc.skinChangeFraction
  return { occluded: byPerson || bySkin, personOverlap, skinDelta }
}
