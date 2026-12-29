import test from 'node:test'
import assert from 'node:assert/strict'
import { createDecisionWindows } from '../src/ingest/decisionWindows.js'

test('segments at or after the watermark are ordered by start and delivered once', () => {
    const w = createDecisionWindows({ settleSec: 5 })
    w.admit({ start: 20000, end: 21000 })
    assert.equal(w.admit({ start: 10000, end: 11000 }).late, false)
    const first = w.evaluate(30000) // watermark 25000
    assert.deepEqual(first.map(s => s.start), [10000, 20000])
    assert.deepEqual(w.evaluate(40000), [])
})

test('a segment before the watermark is late and not buffered', () => {
    const w = createDecisionWindows({ settleSec: 5 })
    w.evaluate(30000)
    const r = w.admit({ start: 24999, end: 26000 })
    assert.equal(r.late, true)
    assert.equal(w.admit({ start: 25000, end: 26000 }).late, false)
    assert.deepEqual(w.evaluate(31000).map(s => s.start), [25000])
})

test('an earlier segment arriving after later ones appears in the next evaluation', () => {
    const w = createDecisionWindows({ settleSec: 5 })
    w.evaluate(30000)
    w.admit({ start: 28000, end: 29000 })
    w.admit({ start: 26000, end: 27000 })
    assert.deepEqual(w.evaluate(40000).map(s => s.start), [26000, 28000])
})
