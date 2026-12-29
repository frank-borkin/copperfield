import { registerProvider } from '../registry.js'
import {
    buildPerson,
    createOnnxEstimator,
    decodeLetterboxed,
    decodeYoloRows,
    hwcToChw,
    unletterbox,
} from './common.js'

/**
 * YOLO-pose (Ultralytics ONNX export). Input: float32 [1, 3, S, S] RGB in 0..1,
 * letterboxed. Output: [1, 56, N] (or [1, N, 56]) rows of cx, cy, w, h, score
 * and 17 x (x, y, conf).
 *
 * Options: `modelPath` (required), `inputSize` (default 640), `scoreThreshold`
 * (default 0.25), `iouThreshold` (default 0.45), `sessionOptions`.
 */
export function createYoloPose(options = {}, deps = {}) {
    const size = options.inputSize ?? 640
    const scoreThreshold = options.scoreThreshold ?? 0.25
    const iouThreshold = options.iouThreshold ?? 0.45
    return createOnnxEstimator('onnx-yolo-pose', options, deps, {
        async infer({ session, ort, sharp, frame }) {
            const { rgb, lb } = await decodeLetterboxed(sharp, frame, size, size)
            const input = new ort.Tensor('float32', hwcToChw(rgb, size, size), [1, 3, size, size])
            const out = await session.run({ [session.inputNames[0]]: input })
            const tensor = out[session.outputNames[0]]
            const rows = decodeYoloRows(tensor.data, tensor.dims, scoreThreshold, iouThreshold)
            return rows
                .filter((r) => r.kpts)
                .map((r) => {
                    const a = unletterbox(lb, r.box.x, r.box.y)
                    const b = unletterbox(lb, r.box.x + r.box.w, r.box.y + r.box.h)
                    const pt = (i) => {
                        const p = unletterbox(lb, r.kpts[i * 3], r.kpts[i * 3 + 1])
                        return { x: p.x, y: p.y, c: r.kpts[i * 3 + 2] }
                    }
                    return buildPerson(pt, { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y })
                })
        },
    })
}

registerProvider('pose', 'onnx-yolo-pose', {
    locality: 'local',
    create: (options, deps) => createYoloPose(options, deps),
})
