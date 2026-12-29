/**
 * Shared helpers for the ONNX Pose_Estimator adapters.
 *
 * Nothing here reads files or touches the network. `onnxruntime-node` and
 * `sharp` are imported lazily, so the AGM starts and the tests run without
 * them. Model weights are never downloaded: `modelPath` must be a local path
 * the operator supplied, and `onnxruntime-node` opens it itself.
 */

/** COCO-17 index of each keypoint the gesture pipeline uses. */
export const COCO_INDEX = Object.freeze({
    nose: 0,
    left_eye: 1,
    right_eye: 2,
    left_ear: 3,
    right_ear: 4,
    left_shoulder: 5,
    right_shoulder: 6,
    left_wrist: 9,
    right_wrist: 10,
})
export const COCO_COUNT = 17

const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\//i

/**
 * Validate a configured model path. Remote locations are refused so an adapter
 * can never be pointed at a download.
 * @param {unknown} value
 * @param {string} name option name for the error message
 * @returns {string}
 */
export function requireLocalPath(value, name = 'modelPath') {
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`poseEstimator.options.${name} must be a file path`)
    }
    if (URL_LIKE.test(value)) {
        throw new Error(`poseEstimator.options.${name} must be a local file path, not a URL`)
    }
    return value
}

/** Lazily import onnxruntime-node (or use an injected module). */
export async function loadOrt(deps = {}) {
    if (deps.ort) return deps.ort
    try {
        const mod = await import('onnxruntime-node')
        return mod.default ?? mod
    } catch (err) {
        throw new Error(
            `onnxruntime-node is not installed or failed to load (${err.message}). ` +
                'Run npm install in agm/ to use an ONNX pose estimator.'
        )
    }
}

/** Lazily import sharp (or use an injected function). */
export async function loadSharp(deps = {}) {
    if (deps.sharp) return deps.sharp
    try {
        const mod = await import('sharp')
        return mod.default ?? mod
    } catch (err) {
        throw new Error(
            `sharp is not installed or failed to load (${err.message}). ` +
                'Run npm install in agm/ to use an ONNX pose estimator.'
        )
    }
}

export function throwIfAborted(signal) {
    if (signal?.aborted) throw new Error('aborted')
}

/**
 * Letterbox geometry: scale a src image to fit inside dst keeping aspect, then
 * centre it with padding.
 */
export function letterboxGeometry(srcW, srcH, dstW, dstH) {
    const scale = Math.min(dstW / srcW, dstH / srcH)
    const nw = Math.max(1, Math.round(srcW * scale))
    const nh = Math.max(1, Math.round(srcH * scale))
    const padX = Math.floor((dstW - nw) / 2)
    const padY = Math.floor((dstH - nh) / 2)
    return { scale, nw, nh, padX, padY, dstW, dstH }
}

/** Map a point in letterboxed input pixels back to source frame pixels. */
export function unletterbox(lb, x, y) {
    return { x: (x - lb.padX) / lb.scale, y: (y - lb.padY) / lb.scale }
}

/**
 * Decode a JPEG and letterbox it to dstW x dstH RGB (HWC, uint8).
 * @returns {Promise<{rgb: Buffer, lb: ReturnType<typeof letterboxGeometry>}>}
 */
export async function decodeLetterboxed(sharp, frame, dstW, dstH) {
    const lb = letterboxGeometry(frame.width, frame.height, dstW, dstH)
    const rgb = await sharp(frame.jpeg)
        .removeAlpha()
        .resize(lb.nw, lb.nh, { fit: 'fill' })
        .extend({
            top: lb.padY,
            bottom: dstH - lb.nh - lb.padY,
            left: lb.padX,
            right: dstW - lb.nw - lb.padX,
            background: { r: 114, g: 114, b: 114 },
        })
        .raw()
        .toBuffer()
    return { rgb, lb }
}

/** Decode a JPEG crop of the frame, stretched to dstW x dstH RGB (HWC, uint8). */
export async function decodeCrop(sharp, frame, box, dstW, dstH) {
    const left = clamp(Math.floor(box.x), 0, frame.width - 1)
    const top = clamp(Math.floor(box.y), 0, frame.height - 1)
    const width = clamp(Math.ceil(box.w), 1, frame.width - left)
    const height = clamp(Math.ceil(box.h), 1, frame.height - top)
    const rgb = await sharp(frame.jpeg)
        .removeAlpha()
        .extract({ left, top, width, height })
        .resize(dstW, dstH, { fit: 'fill' })
        .raw()
        .toBuffer()
    return { rgb, region: { x: left, y: top, w: width, h: height } }
}

function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v))
}

/** HWC uint8 RGB to a planar CHW Float32Array, `(v / 255 - mean) / std` per channel. */
export function hwcToChw(rgb, w, h, mean = [0, 0, 0], std = [1, 1, 1], scale = 1 / 255) {
    const plane = w * h
    const out = new Float32Array(3 * plane)
    for (let i = 0; i < plane; i++) {
        for (let c = 0; c < 3; c++) {
            out[c * plane + i] = (rgb[i * 3 + c] * scale - mean[c]) / std[c]
        }
    }
    return out
}

/** HWC uint8 RGB to an Int32Array (MoveNet input). */
export function hwcToInt32(rgb) {
    return Int32Array.from(rgb)
}

/**
 * Build a Person from a flat list of [x, y, c] triples in COCO-17 order.
 * Keypoints are already in source-frame pixels. Confidence is clamped to 0..1.
 * Only the keypoints the pipeline needs are kept, and there is no identifier.
 * @param {(i: number) => {x: number, y: number, c: number}} get
 * @param {{x: number, y: number, w: number, h: number}} [box]
 */
export function buildPerson(get, box) {
    const keypoints = {}
    for (const [name, idx] of Object.entries(COCO_INDEX)) {
        const k = get(idx)
        if (!k || !Number.isFinite(k.x) || !Number.isFinite(k.y)) continue
        const c = Number.isFinite(k.c) ? Math.min(1, Math.max(0, k.c)) : 0
        keypoints[name] = { x: k.x, y: k.y, c }
    }
    const person = { keypoints }
    if (box) person.box = box
    return person
}

export function iou(a, b) {
    const x1 = Math.max(a.x, b.x)
    const y1 = Math.max(a.y, b.y)
    const x2 = Math.min(a.x + a.w, b.x + b.w)
    const y2 = Math.min(a.y + a.h, b.y + b.h)
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
    const union = a.w * a.h + b.w * b.h - inter
    return union <= 0 ? 0 : inter / union
}

/** Greedy non-maximum suppression. Items need `box` and `score`. */
export function nms(items, iouThreshold) {
    const sorted = [...items].sort((p, q) => q.score - p.score)
    const kept = []
    for (const it of sorted) {
        if (kept.every((k) => iou(k.box, it.box) <= iouThreshold)) kept.push(it)
    }
    return kept
}

/**
 * Decode an Ultralytics-style YOLO output into candidate rows. Accepts
 * `[1, C, N]` (channels first, the usual export) or `[1, N, C]`. Each row has
 * cx, cy, w, h, score at channels 0 to 4, optionally followed by 17 keypoint
 * triples.
 * @returns {{box: {x,y,w,h}, score: number, kpts: Float32Array|null}[]} boxes in input pixels
 */
export function decodeYoloRows(data, dims, scoreThreshold, iouThreshold) {
    const [, d1, d2] = dims.length === 3 ? dims : [1, dims[0], dims[1]]
    const channelsFirst = d1 < d2
    const C = channelsFirst ? d1 : d2
    const N = channelsFirst ? d2 : d1
    const at = (n, c) => (channelsFirst ? data[c * N + n] : data[n * C + c])
    const hasKpts = C >= 5 + COCO_COUNT * 3
    const rows = []
    for (let n = 0; n < N; n++) {
        const score = at(n, 4)
        if (!(score >= scoreThreshold)) continue
        const w = at(n, 2)
        const h = at(n, 3)
        const row = {
            box: { x: at(n, 0) - w / 2, y: at(n, 1) - h / 2, w, h },
            score,
            kpts: null,
        }
        if (hasKpts) {
            row.kpts = new Float32Array(COCO_COUNT * 3)
            for (let i = 0; i < COCO_COUNT * 3; i++) row.kpts[i] = at(n, 5 + i)
        }
        rows.push(row)
    }
    return nms(rows, iouThreshold)
}

/**
 * Create the shared adapter shell: lazy ort session, load, detect, close.
 * `infer(session, ort, sharp, frame, opts)` returns Person[].
 */
export function createOnnxEstimator(kind, options, deps, hooks) {
    const modelPath = requireLocalPath(options.modelPath)
    let ort = null
    let sharp = null
    let session = null
    let aux = null
    return {
        async load() {
            if (session) return
            ort = await loadOrt(deps)
            sharp = await loadSharp(deps)
            const sessionOptions = options.sessionOptions ?? {}
            session = await ort.InferenceSession.create(modelPath, sessionOptions)
            if (hooks.loadExtra) aux = await hooks.loadExtra({ ort, sessionOptions })
        },
        async detect(frame, opts = {}) {
            if (!session) throw new Error(`${kind} pose estimator is not loaded`)
            throwIfAborted(opts.signal)
            const persons = await hooks.infer({ session, ort, sharp, aux, frame, signal: opts.signal })
            throwIfAborted(opts.signal)
            return persons
        },
        async close() {
            const s = session
            const a = aux
            session = null
            aux = null
            for (const x of [s, a?.session]) {
                if (x && typeof x.release === 'function') await x.release()
            }
        },
    }
}
