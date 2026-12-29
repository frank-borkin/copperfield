import test from 'node:test'
import assert from 'node:assert/strict'
import { createRegionTrackState, stepRegion } from '../src/region/regionTracker.js'

const cfg = { confirmationCount: 3, frameIntervalSec: 5, occlusion: { maxOccludedSec: 20 } }
const good = (tMs) => ({ tMs, changed: true, steady: true, occluded: false, suspended: false })

function run(samples) {
    let s = createRegionTrackState()
    const out = []
    for (const x of samples) {
        const r = stepRegion(s, x, cfg)
        s = r.state
        out.push(r)
    }
    return out
}

test('confirms after confirmationCount consecutive counting samples', () => {
    const r = run([good(0), good(5000), good(10000)])
    assert.deepEqual(r.map((x) => x.confirmed), [false, false, true])
})

test('non-counting samples reset the run', () => {
    for (const bad of [{ changed: false }, { steady: false }, { occluded: true }, { suspended: true }]) {
        const r = run([good(0), good(5000), { ...good(10000), ...bad }, good(15000)])
        assert.equal(r.some((x) => x.confirmed), false)
        assert.equal(r[3].state.run, 1)
    }
})

test('a gap over 1.5 intervals resets the run', () => {
    const r = run([good(0), good(5000), good(5000 + 7501)])
    assert.equal(r[2].state.run, 1)
    assert.equal(r[2].confirmed, false)
    assert.equal(run([good(0), good(7500)])[1].state.run, 2)
})

test('prolonged occlusion is reported once per episode', () => {
    const occ = (tMs) => ({ ...good(tMs), occluded: true })
    const r = run([occ(0), occ(10000), occ(20000), occ(21000), occ(30000), good(35000), occ(40000), occ(61000)])
    assert.deepEqual(r.map((x) => x.prolongedOcclusion), [false, false, false, true, false, false, false, true])
})
