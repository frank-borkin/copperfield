import test from 'node:test'
import assert from 'node:assert/strict'

process.env.NODE_ENV = 'test'
const { createPoseCore, createPoseWorker } = await import('../src/gesture/poseWorker.js')
const { createFakePoseEstimator } = await import('../src/providers/pose/fake.js')

const cfg = { keypointConfidence: 0.5, headProximity: 1.5 }
const kp = (x, y, c = 0.9) => ({ x, y, c })
const touching = {
    box: { x: 0, y: 0, w: 50, h: 100 },
    keypoints: { nose: kp(100, 100), left_eye: kp(90, 90), right_eye: kp(110, 90), left_wrist: kp(100, 70) },
}
const idle = { keypoints: { nose: kp(100, 100), left_eye: kp(90, 90), right_eye: kp(110, 90) } }
const frame = () => ({ width: 10, height: 10, jpeg: Buffer.from([1, 2, 3]) })

test('core returns only counts, with non-touching people still detected', async () => {
    const core = createPoseCore(createFakePoseEstimator({ persons: [touching, idle, idle] }))
    const r = await core.countGesture(frame(), cfg)
    assert.deepEqual(r, { detected: 3, atHead: 1 })
})

test('core personBoxes returns boxes only', async () => {
    const core = createPoseCore(createFakePoseEstimator({ persons: [touching, idle] }))
    const r = await core.personBoxes(frame())
    assert.equal(r.length, 2)
    assert.deepEqual(r[0], { x: 0, y: 0, w: 50, h: 100 })
    assert.deepEqual(Object.keys(r[1]).sort(), ['h', 'w', 'x', 'y'])
})

test('core reports a load failure with code pose_load_failed', async () => {
    const est = createFakePoseEstimator()
    est.load = async () => {
        throw new Error('no model')
    }
    const core = createPoseCore(est)
    await assert.rejects(core.countGesture(frame(), cfg), { code: 'pose_load_failed' })
})

test('real worker thread runs the estimator and returns counts', async () => {
    const w = createPoseWorker({ poseEstimator: { kind: 'fake', options: { persons: [touching, idle] } } })
    await w.load()
    assert.deepEqual(await w.countGesture(frame(), cfg), { detected: 2, atHead: 1 })
    assert.equal((await w.personBoxes(frame())).length, 2)
    await w.close()
})

test('real worker thread reports an unknown kind as pose_load_failed', async () => {
    const w = createPoseWorker({ poseEstimator: { kind: 'nope' } })
    await assert.rejects(w.load(), { code: 'pose_load_failed' })
    await w.close()
})
