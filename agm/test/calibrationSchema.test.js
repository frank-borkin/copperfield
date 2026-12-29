import { test } from 'node:test'
import assert from 'node:assert/strict'
import { serialise, parse } from '../src/calibration/schema.js'

const base = () => ({
    schema: 1,
    version: 'v0001',
    previousVersion: null,
    game: 'g',
    camera: 'default',
    instanceId: 0,
    capturedAt: '2025-03-01T18:00:00Z',
    author: 'op',
    frame: { width: 1920, height: 1080 },
    regions: [
        { id: 'r1', name: 'A', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, tickItem: 't', states: [{ name: 's', reference: { image: 'v0001/r1/s.jpg', sha256: 'ab' } }, { name: 'u' }] },
        { id: 'r2', name: 'B', polygon: [[0.5, 0.5], [0.6, 0.5], [0.6, 0.6]] },
    ],
})

test('round trip', () => {
    const r = parse(serialise(base()))
    assert.equal(r.ok, true)
    assert.deepEqual(r.calibration, base())
})

for (const k of ['game', 'camera', 'capturedAt', 'author', 'version']) {
    test(`rejects missing ${k}`, () => {
        const c = base()
        delete c[k]
        assert.equal(parse(JSON.stringify(c)).ok, false)
    })
}

test('region needs exactly one of rect or polygon', () => {
    const both = base()
    both.regions[0].polygon = [[0, 0], [1, 0], [1, 1]]
    assert.equal(parse(both).ok, false)
    const none = base()
    delete none.regions[0].rect
    assert.equal(parse(none).ok, false)
})

test('rejects invalid JSON and short polygons', () => {
    assert.equal(parse('{').ok, false)
    const c = base()
    c.regions[1].polygon = [[0, 0], [1, 1]]
    assert.equal(parse(c).ok, false)
})
