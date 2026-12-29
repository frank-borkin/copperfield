/**
 * Local image handling for Region_Vision (Requirements 36.1, 40.1).
 *
 * Each Frame is decoded once with `sharp`, resized to at most ANALYSIS_MAX_WIDTH px wide
 * for analysis. For a Region the bounding box is extracted, pixels outside a polygon are
 * set to neutral grey, and the crop is resized to a 64 px canvas
 * (`{ w, h, luma, rgb, mask }`). Model crops come from the original full-resolution bytes.
 *
 * `sharp` is loaded lazily, so importing this module works without it installed. Tests
 * may inject `deps.sharp`. Nothing is written to disk.
 */

export const ANALYSIS_MAX_WIDTH = 960
export const CANVAS_SIZE = 64
export const NEUTRAL_GREY = 128

let sharpPromise = null

/** Load `sharp` once. Rejects with a clear message when it is not installed. */
export function loadSharp() {
    if (!sharpPromise) {
        sharpPromise = import('sharp').then((m) => m.default ?? m).catch(() => {
            sharpPromise = null
            throw new Error('no image library available (sharp is not installed)')
        })
    }
    return sharpPromise
}

/** Region corner points in normalised frame coordinates. */
export function regionPoints(region) {
    if (region.rect) {
        const { x, y, w, h } = region.rect
        return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    }
    return region.polygon
}

/**
 * Pixel bounding box of a Region in a W by H image, clamped to the image and at least 1 px.
 * @returns {{left:number, top:number, width:number, height:number}}
 */
export function regionBox(region, W, H) {
    const pts = regionPoints(region)
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const [x, y] of pts) {
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
    }
    const left = Math.min(W - 1, Math.max(0, Math.floor(minX * W)))
    const top = Math.min(H - 1, Math.max(0, Math.floor(minY * H)))
    const right = Math.min(W, Math.max(left + 1, Math.ceil(maxX * W)))
    const bottom = Math.min(H, Math.max(top + 1, Math.ceil(maxY * H)))
    return { left, top, width: right - left, height: bottom - top }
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

/**
 * Mask over a `mw` by `mh` grid laid on `box` (pixels of a W by H image): 1 inside the
 * Region, 0 outside. A rectangle Region is all ones.
 * @returns {Uint8Array}
 */
export function regionMask(region, box, W, H, mw, mh) {
    const mask = new Uint8Array(mw * mh)
    if (region.rect) return mask.fill(1)
    const pts = region.polygon
    for (let r = 0; r < mh; r++) {
        const ny = (box.top + ((r + 0.5) / mh) * box.height) / H
        for (let c = 0; c < mw; c++) {
            const nx = (box.left + ((c + 0.5) / mw) * box.width) / W
            if (pointInPolygon(nx, ny, pts)) mask[r * mw + c] = 1
        }
    }
    return mask
}

/** BT.601 luma of an interleaved RGB buffer. */
export function lumaOf(rgb, n) {
    const luma = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
        luma[i] = Math.round(0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2])
    }
    return luma
}

/**
 * @param {{ sharp?: Function }} [deps]  injectable `sharp` for tests
 */
export function createImaging(deps = {}) {
    const getSharp = () => (deps.sharp ? Promise.resolve(deps.sharp) : loadSharp())

    /**
     * Decode a Frame once and resize it for analysis.
     * @param {Buffer|Uint8Array} bytes  encoded image (JPEG or PNG)
     * @returns {Promise<{ w:number, h:number, fullW:number, fullH:number, rgb:Buffer, bytes:Buffer|Uint8Array }>}
     */
    async function decodeFrame(bytes) {
        const sharp = await getSharp()
        const meta = await sharp(bytes).metadata()
        const fullW = meta.width
        const fullH = meta.height
        if (!fullW || !fullH) throw new Error('unreadable frame')
        const { data, info } = await sharp(bytes)
            .resize({ width: ANALYSIS_MAX_WIDTH, withoutEnlargement: true })
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })
        return { w: info.width, h: info.height, fullW, fullH, rgb: data, bytes }
    }

    /**
     * Analysis canvas for a Region from a decoded Frame.
     * @param {Awaited<ReturnType<typeof decodeFrame>>} frame
     * @param {object} region  `{ rect }` or `{ polygon }`, normalised coordinates
     * @param {{ size?: number }} [opts]  longest side of the canvas, default 64
     * @returns {Promise<{ w:number, h:number, luma:Uint8Array, rgb:Uint8Array, mask:Uint8Array }>}
     */
    async function regionCanvas(frame, region, opts = {}) {
        const size = opts.size ?? CANVAS_SIZE
        const sharp = await getSharp()
        const box = regionBox(region, frame.w, frame.h)

        // Copy the bounding box out of the decoded frame and grey out pixels outside a polygon.
        const crop = Buffer.alloc(box.width * box.height * 3)
        const cropMask = regionMask(region, box, frame.w, frame.h, box.width, box.height)
        for (let y = 0; y < box.height; y++) {
            for (let x = 0; x < box.width; x++) {
                const si = ((box.top + y) * frame.w + box.left + x) * 3
                const di = (y * box.width + x) * 3
                if (cropMask[y * box.width + x]) {
                    crop[di] = frame.rgb[si]
                    crop[di + 1] = frame.rgb[si + 1]
                    crop[di + 2] = frame.rgb[si + 2]
                } else {
                    crop[di] = crop[di + 1] = crop[di + 2] = NEUTRAL_GREY
                }
            }
        }

        const { data, info } = await sharp(crop, { raw: { width: box.width, height: box.height, channels: 3 } })
            .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: false })
            .raw()
            .toBuffer({ resolveWithObject: true })
        const w = info.width
        const h = info.height
        const rgb = new Uint8Array(data.buffer, data.byteOffset, w * h * 3).slice()
        return { w, h, luma: lumaOf(rgb, w * h), rgb, mask: regionMask(region, box, frame.w, frame.h, w, h) }
    }

    /**
     * Full-resolution JPEG crop of a Region's bounding box from the original bytes, for models.
     * Pixels outside a polygon are left as they are.
     * @param {Buffer|Uint8Array} bytes  original encoded Frame
     * @param {object} region
     * @param {{ quality?: number }} [opts]
     * @returns {Promise<Buffer>}
     */
    async function extractCrop(bytes, region, opts = {}) {
        const sharp = await getSharp()
        const meta = await sharp(bytes).metadata()
        const box = regionBox(region, meta.width, meta.height)
        return sharp(bytes).extract(box).jpeg({ quality: opts.quality ?? 90 }).toBuffer()
    }

    return { decodeFrame, regionCanvas, extractCrop }
}
