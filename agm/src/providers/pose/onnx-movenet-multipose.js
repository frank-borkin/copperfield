import { registerProvider } from '../registry.js'
import {
    COCO_COUNT,
    buildPerson,
    createOnnxEstimator,
    decodeLetterboxed,
    hwcToInt32,
    unletterbox,
} from './common.js'

/**
 * MoveNet MultiPose (ONNX export). Input: int32 [1, S, S, 3] RGB, letterboxed.
 * Output: float [1, 6, 56]; per person 17 x (y, x, score) normalised to the
 * input, then ymin, xmin, ymax, xmax, score.
 *
 * Options: `modelPath` (required), `inputSize` (default 256, a multiple of 32),
 * `minPersonScore` (default 0.2), `sessionOptions`.
 */
export function createMoveNetMultiPose(options = {}, deps = {}) {
    const size = options.inputSize ?? 256
    const minScore = options.minPersonScore ?? 0.2
    return createOnnxEstimator('onnx-movenet-multipose', options, deps, {
        async infer({ session, ort, sharp, frame }) {
            const { rgb, lb } = await decodeLetterboxed(sharp, frame, size, size)
            const input = new ort.Tensor('int32', hwcToInt32(rgb), [1, size, size, 3])
            const out = await session.run({ [session.inputNames[0]]: input })
            const tensor = out[session.outputNames[0]]
            const data = tensor.data
            const stride = COCO_COUNT * 3 + 5
            const persons = []
            for (let n = 0; n + stride <= data.length; n += stride) {
                if (!(data[n + stride - 1] >= minScore)) continue
                const pt = (i) => {
                    const p = unletterbox(lb, data[n + i * 3 + 1] * size, data[n + i * 3] * size)
                    return { x: p.x, y: p.y, c: data[n + i * 3 + 2] }
                }
                const a = unletterbox(lb, data[n + 52] * size, data[n + 51] * size)
                const b = unletterbox(lb, data[n + 54] * size, data[n + 53] * size)
                persons.push(buildPerson(pt, { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y }))
            }
            return persons
        },
    })
}

registerProvider('pose', 'onnx-movenet-multipose', {
    locality: 'local',
    create: (options, deps) => createMoveNetMultiPose(options, deps),
})
