import test from 'node:test'
import assert from 'node:assert/strict'

process.env.NODE_ENV = 'test'
const { createProvider, validatePoseKind } = await import('../src/providers/index.js')
const { registerProvider } = await import('../src/providers/registry.js')

test('pose registry rejects remote factories', () => {
    assert.throws(() =>
        registerProvider('pose', 'cloud-pose', { locality: 'remote', create: () => ({}) })
    )
})

test('createProvider throws for unknown pose kind', () => {
    assert.throws(() => createProvider('pose', { kind: 'nope' }))
    assert.deepEqual(validatePoseKind('fake'), [])
    assert.equal(validatePoseKind('nope').length, 1)
})

test('fake pose estimator returns scripted persons and counts calls', async () => {
    const p = createProvider('pose', {
        kind: 'fake',
        options: { script: [[{ keypoints: {} }], []] },
    })
    await p.load()
    const frame = { width: 1, height: 1, jpeg: Buffer.alloc(0) }
    assert.equal((await p.detect(frame)).length, 1)
    assert.equal((await p.detect(frame)).length, 0)
    assert.equal(p.detectCalls, 2)
    await p.close()
    assert.equal(p.closeCalls, 1)
})
