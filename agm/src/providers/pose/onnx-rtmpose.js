import { registerProvider } from '../registry.js'
import {
    COCO_COUNT,
    buildPerson,
    createOnnxEstimator,
    decodeCrop,
    decodeLetterboxed,
    decodeYoloRows,
    hwcToChw,
    requireLocalPath,
    unletterbox,
} from './common.js'

const MEAN = [123.675, 116.28, 103.53]
const STD = [58.395, 57.12, 57.375]

/**
 * RTMPose (top-down, SimCC head, ONNX). Input: float32 [1, 3, H, W] RGB,
 * normalised with the ImageNet mean and std. Outputs: simcc_x [1, 17, W*r] and
 * simcc_y [1, 17, H*r] with split ratio r (default 2).
 *
 * RTMPose estimates one person per crop. To find several people it needs a
 * person box source: set `detectorPath` to a local YOLO-style ONNX model (a
 * YOLO-pose or person-detection export, rows of cx, cy, w, h, score). Without
 * it the whole frame is treated as one person.
 *
 * Options: `modelPath` (required), `detectorPath`, `inputWidth` (192),
 * `inputHeight` (256), `detectorSize` (640), `splitRatio` (2),
 * `scoreThreshold` (0.3), `iouThreshold` (0.45), `boxPadding` (1.25),
 * `maxPersons` (10), `sessionOptions`.
 */
export function createRtmPose(options = {}, deps = {}) {
    const inW = options.inputWidth ?? 192
    const inH = options.inputHeight ?? 256
    const ratio = options.splitRatio ?? 2
    const detSize = options.detectorSize ?? 640
    const scoreThreshold = options.scoreThreshold ?? 0.3
    const iouThreshold = options.iouThreshold ?? 0.45
    const pad = options.boxPadding ?? 1.25
    const maxPersons = options.maxPersons ?? 10
    const detectorPath = options.detectorPath ? requireLocalPath(options.detectorPath, 'detectorPath') : null

    async function personBoxes({ aux, ort, sharp, frame }) {
        const whole = { x: 0, y: 0, w: frame.width, h: frame.height }
        if (!aux?.session) return [whole]
        const { rgb, lb } = await decodeLetterboxed(sharp, frame, detSize, detSize)
        const input = new ort.Tensor('float32', hwcToChw(rgb, detSize, detSize), [1, 3, detSize, detSize])
        const out = await aux.session.run({ [aux.session.inputNames[0]]: input })
        const t = out[aux.session.outputNames[0]]
        return decodeYoloRows(t.data, t.dims, scoreThreshold, iouThreshold)
            .slice(0, maxPersons)
            .map((r) => {
                const a = unletterbox(lb, r.box.x, r.box.y)
                const b = unletterbox(lb, r.box.x + r.box.w, r.box.y + r.box.h)
                const cx = (a.x + b.x) / 2
                const cy = (a.y + b.y) / 2
                const w = (b.x - a.x) * pad
                const h = (b.y - a.y) * pad
                return { x: cx - w / 2, y: cy - h / 2, w, h }
            })
    }

    function argmax(arr, start, len) {
        let best = 0
        let bestV = -Infinity
        for (let i = 0; i < len; i++) {
            const v = arr[start + i]
            if (v > bestV) {
                bestV = v
                best = i
            }
        }
        return { index: best, value: bestV }
    }

    return createOnnxEstimator('onnx-rtmpose', options, deps, {
        async loadExtra({ ort, sessionOptions }) {
            if (!detectorPath) return null
            return { session: await ort.InferenceSession.create(detectorPath, sessionOptions) }
        },
        async infer({ session, ort, sharp, aux, frame, signal }) {
            const boxes = await personBoxes({ aux, ort, sharp, frame })
            const persons = []
            for (const box of boxes) {
                if (signal?.aborted) throw new Error('aborted')
                const { rgb, region } = await decodeCrop(sharp, frame, box, inW, inH)
                const input = new ort.Tensor('float32', hwcToChw(rgb, inW, inH, MEAN, STD, 1), [1, 3, inH, inW])
                const out = await session.run({ [session.inputNames[0]]: input })
                const sx = out[session.outputNames[0]]
                const sy = out[session.outputNames[1]]
                const lx = sx.dims[2]
                const ly = sy.dims[2]
                const pt = (i) => {
                    const ax = argmax(sx.data, i * lx, lx)
                    const ay = argmax(sy.data, i * ly, ly)
                    return {
                        x: region.x + ((ax.index / ratio) / inW) * region.w,
                        y: region.y + ((ay.index / ratio) / inH) * region.h,
                        c: Math.min(ax.value, ay.value),
                    }
                }
                if (sx.dims[1] < COCO_COUNT) continue
                persons.push(buildPerson(pt, region))
            }
            return persons
        },
    })
}

registerProvider('pose', 'onnx-rtmpose', {
    locality: 'local',
    create: (options, deps) => createRtmPose(options, deps),
})
