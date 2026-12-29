import test from 'node:test'
import assert from 'node:assert/strict'
import { driftMetrics, exceedsDrift, stepDrift, createDriftState, createDriftMonitor } from '../src/region/drift.js'

const cfg = { drift: { shiftFraction: 0.03, minCorrelation: 0.8, lumaDelta: 0.15, sharpnessRatio: 0.5, confirmSamples: 2, clearSamples: 3 } }

// Deterministic textured 160x90 image with a distinctive block at (60, 40).
function image(shiftX = 0, shiftY = 0, gain = 1) {
    const w = 160
    const h = 90
    const luma = new Uint8Array(w * h).fill(100)
    for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
            const v = ((x * 37 + y * 91 + x * y * 13) % 200) + 20
            luma[(40 + y + shiftY) * w + 60 + x + shiftX] = Math.min(255, Math.round(v * gain))
        }
    }
    return { w, h, luma }
}
function patch() {
    const img = image()
    const luma = new Uint8Array(16 * 16)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) luma[y * 16 + x] = img.luma[(40 + y) * 160 + 60 + x]
    return { x: 60, y: 40, w: 16, h: 16, luma }
}

test('identical image gives no drift', () => {
    const m = driftMetrics(patch(), image(), cfg)
    assert.equal(m.shiftFraction, 0)
    assert.ok(m.correlation > 0.999)
    assert.equal(m.lumaDelta, 0)
    assert.ok(Math.abs(m.sharpnessRatio - 1) < 1e-9)
    assert.equal(exceedsDrift(m, cfg), false)
})

test('a shifted image reports the shift', () => {
    const m = driftMetrics(patch(), image(5, 0), cfg)
    assert.ok(Math.abs(m.shiftFraction - 5 / 160) < 1e-9)
    assert.ok(m.correlation > 0.99)
    assert.equal(exceedsDrift(m, cfg), true)
})

test('a brightness change shows in lumaDelta', () => {
    const m = driftMetrics(patch(), image(0, 0, 0.5), cfg)
    assert.ok(m.lumaDelta > 0.1)
})

test('exceedsDrift fires on each single metric', () => {
    const ok = { shiftFraction: 0, correlation: 1, lumaDelta: 0, sharpnessRatio: 1 }
    assert.equal(exceedsDrift(ok, cfg), false)
    for (const bad of [{ shiftFraction: 0.1 }, { correlation: 0.1 }, { lumaDelta: 0.5 }, { sharpnessRatio: 0.1 }]) {
        assert.equal(exceedsDrift({ ...ok, ...bad }, cfg), true)
    }
})

function steps(seq, start = createDriftState()) {
    let s = start
    const emits = []
    for (const [exceeds, event] of seq) {
        const r = stepDrift(s, exceeds, event ?? null, cfg)
        s = r.state
        emits.push(r.emit)
    }
    return { s, emits }
}

test('needs confirmSamples consecutive exceeding samples, then clears after clearSamples', () => {
    const { s, emits } = steps([[true], [false], [true], [true], [false], [false], [false]])
    assert.deepEqual(emits, [null, null, null, 'detected', null, null, 'cleared_auto'])
    assert.equal(s.drifting, false)
})

test('recalibrated clears at once', () => {
    const { s, emits } = steps([[true], [true], [true, 'recalibrated']])
    assert.deepEqual(emits, [null, 'detected', 'cleared_recalibrated'])
    assert.equal(s.drifting, false)
})

test('override resumes and blocks re-entry until clearSamples matching samples', () => {
    const { s, emits } = steps([[true], [true], [true, 'override'], [true], [true], [false], [false], [false], [true], [true]])
    assert.deepEqual(emits, [null, 'detected', 'override', null, null, null, null, null, null, 'detected'])
    assert.equal(s.drifting, true)
})

test('monitor logs detection with metrics, alerts once and honours override', () => {
    const rows = []
    const alerts = []
    const m = createDriftMonitor({
        cfg,
        decisionLog: { write: (r) => rows.push(r) },
        sessions: { current: () => 's1' },
        notifyOperator: (...a) => alerts.push(a),
        getReference: () => patch(),
    })
    m.check(1, image(10, 0))
    assert.equal(m.isDrifting(1), false)
    const r = m.check(1, image(10, 0))
    assert.equal(r.emit, 'detected')
    assert.equal(m.isDrifting(1), true)
    assert.equal(rows[0].kind, 'region_drift')
    assert.equal(rows[0].reasonCategory, 'detected')
    assert.match(rows[0].reason, /shift=/)
    assert.equal(alerts.length, 1)
    m.override(1, 'sam')
    assert.equal(m.isDrifting(1), false)
    assert.equal(rows[1].reasonCategory, 'override')
    assert.equal(rows[1].operator, 'sam')
    m.check(1, image(10, 0))
    m.check(1, image(10, 0))
    assert.equal(alerts.length, 1)
})
