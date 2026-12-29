import test from 'node:test'
import assert from 'node:assert/strict'
process.env.NODE_ENV = 'test'
const { createProvider, validatePoseKind } = await import('../src/providers/index.js')
const { letterboxGeometry, unletterbox, requireLocalPath, decodeYoloRows } = await import(
    '../src/providers/pose/common.js'
)

// Chainable stand-in for sharp that returns a zero-filled RGB buffer.
function fakeSharp() {
    let w = 0
    let h = 0
    const chain = {
        removeAlpha: () => chain,
        extract: () => chain,
        extend: () => chain,
        raw: () => chain,
        resize: (a, b) => {
            w = a
            h = b
            return chain
        },
        toBuffer: async () => Buffer.alloc(w * h * 3),
    }
    return () => chain
}
function fakeOrt(outputs, record = {}) {
    return {
        Tensor: class {
            constructor(type, data, dims) {
                Object.assign(this, { type, data, dims })
            }
        },
        InferenceSession: {
            create: async (path) => {
                record.path = path
                return {
                    inputNames: ['in'],
                    outputNames: Object.keys(outputs),
                    run: async (feeds) => {
                        record.feeds = feeds
                        return outputs
                    },
                }
            },
        },
    }
}
const frame = { width: 1280, height: 720, jpeg: Buffer.alloc(4) }

test('all ONNX kinds are registered as local', () => {
    for (const k of ['onnx-movenet-multipose', 'onnx-yolo-pose', 'onnx-rtmpose']) {
        assert.deepEqual(validatePoseKind(k), [])
    }
})

test('load fails clearly when onnxruntime-node is missing, and URLs are refused', async () => {
    const p = createProvider('pose', { kind: 'onnx-yolo-pose', options: { modelPath: '/none.onnx' } }, {
        sharp: fakeSharp(),
    })
    await p.load().then(
        () => {}, // installed: nothing to assert
        (err) => assert.match(err.message, /onnxruntime|none\.onnx|file/i)
    )
    assert.throws(() => requireLocalPath('https://x/model.onnx'))
    assert.throws(() =>
        createProvider('pose', { kind: 'onnx-yolo-pose', options: { modelPath: 'http://x/m.onnx' } })
    )
})

test('letterbox mapping round-trips', () => {
    const lb = letterboxGeometry(1280, 720, 640, 640)
    assert.equal(lb.scale, 0.5)
    const p = unletterbox(lb, lb.padX + 320, lb.padY + 180)
    assert.deepEqual(p, { x: 640, y: 360 })
})

test('movenet maps keypoints to frame pixels and drops weak persons', async () => {
    const S = 256
    const data = new Float32Array(2 * 56)
    // person 0: every keypoint at normalised (y 0.5, x 0.5), score 0.9
    for (let i = 0; i < 17; i++) data.set([0.5, 0.5, 0.9], i * 3)
    data.set([0.25, 0.25, 0.75, 0.75, 0.9], 51)
    data[55] = 0.9
    // person 1 below threshold
    data[56 + 55] = 0.05
    const p = createProvider(
        'pose',
        { kind: 'onnx-movenet-multipose', options: { modelPath: 'm.onnx' } },
        { ort: fakeOrt({ o: { data, dims: [1, 2, 56] } }), sharp: fakeSharp() }
    )
    await p.load()
    const persons = await p.detect(frame)
    assert.equal(persons.length, 1)
    const nose = persons[0].keypoints.nose
    assert.ok(Math.abs(nose.x - 640) < 1 && Math.abs(nose.y - 360) < 1)
    assert.ok(Math.abs(nose.c - 0.9) < 1e-6)
    assert.deepEqual(Object.keys(persons[0].keypoints).sort(), [
        'left_ear', 'left_eye', 'left_shoulder', 'left_wrist', 'nose',
        'right_ear', 'right_eye', 'right_shoulder', 'right_wrist',
    ])
    assert.equal('id' in persons[0], false)
    assert.ok(S > 0)
    await p.close()
})

test('yolo-pose decodes channels-first output with NMS', async () => {
    const N = 60
    const C = 56
    const data = new Float32Array(C * N)
    const set = (n, c, v) => (data[c * N + n] = v)
    for (const n of [0, 1]) {
        // two near-identical detections of one person; the weaker is suppressed
        set(n, 0, 320); set(n, 1, 320); set(n, 2, 100); set(n, 3, 200)
        set(n, 4, n === 0 ? 0.9 : 0.8)
        for (let i = 0; i < 17; i++) { set(n, 5 + i * 3, 320); set(n, 6 + i * 3, 300); set(n, 7 + i * 3, 0.7) }
    }
    set(2, 4, 0.01)
    const rows = decodeYoloRows(data, [1, C, N], 0.25, 0.45)
    assert.equal(rows.length, 1)
    const p = createProvider(
        'pose',
        { kind: 'onnx-yolo-pose', options: { modelPath: 'm.onnx' } },
        { ort: fakeOrt({ o: { data, dims: [1, C, N] } }), sharp: fakeSharp() }
    )
    await p.load()
    const [person] = await p.detect(frame)
    assert.ok(Math.abs(person.keypoints.nose.x - 640) < 1)
    assert.ok(Math.abs(person.keypoints.nose.y - 320) < 1)
    assert.ok(person.box.w > 0)
})

test('rtmpose decodes SimCC output to frame pixels', async () => {
    const kx = new Float32Array(17 * 384)
    const ky = new Float32Array(17 * 512)
    for (let i = 0; i < 17; i++) {
        kx[i * 384 + 192] = 0.8 // x = 96 of 192 (centre)
        ky[i * 512 + 256] = 0.6 // y = 128 of 256 (centre)
    }
    const p = createProvider(
        'pose',
        { kind: 'onnx-rtmpose', options: { modelPath: 'm.onnx' } },
        { ort: fakeOrt({ sx: { data: kx, dims: [1, 17, 384] }, sy: { data: ky, dims: [1, 17, 512] } }), sharp: fakeSharp() }
    )
    await p.load()
    const persons = await p.detect(frame)
    assert.equal(persons.length, 1)
    const k = persons[0].keypoints.left_wrist
    assert.ok(Math.abs(k.x - 640) <= 2 && Math.abs(k.y - 360) <= 2)
    assert.ok(Math.abs(k.c - 0.6) < 1e-6)
})

test('detect before load and after abort are errors', async () => {
    const p = createProvider('pose', { kind: 'onnx-yolo-pose', options: { modelPath: 'm.onnx' } }, {
        ort: fakeOrt({ o: { data: new Float32Array(0), dims: [1, 56, 0] } }),
        sharp: fakeSharp(),
    })
    await assert.rejects(p.detect(frame))
    await p.load()
    const ac = new AbortController()
    ac.abort()
    await assert.rejects(p.detect(frame, { signal: ac.signal }))
})
