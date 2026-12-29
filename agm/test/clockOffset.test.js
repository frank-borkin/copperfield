import test from 'node:test'
import assert from 'node:assert/strict'
import { createClockOffset } from '../src/ingest/clockOffset.js'

const base = { samples: 3, writeLatencySec: 1, maxPlausibleOffsetSec: 60 }

test('fixed offset is used and certain', () => {
    const c = createClockOffset({ ...base, fixedSec: 5 })
    c.sample(100000, 0)
    assert.deepEqual(c.current(), { offsetMs: 5000, certain: true })
    assert.equal(c.adjust(10000), 5000)
})

test('estimate is uncertain until the sample set is full, then uses max plus latency', () => {
    const c = createClockOffset(base)
    assert.equal(c.current().certain, false)
    c.sample(10000, 5000)
    c.sample(12000, 5000)
    assert.equal(c.current().certain, false)
    c.sample(8000, 5000)
    assert.deepEqual(c.current(), { offsetMs: 8000, certain: true })
})

test('only the last N samples count', () => {
    const c = createClockOffset(base)
    for (const v of [50000, 1000, 2000, 3000]) c.sample(v, 0)
    assert.equal(c.current().offsetMs, 4000)
})

test('implausible offset is uncertain', () => {
    const c = createClockOffset(base)
    for (let i = 0; i < 3; i++) c.sample(600000, 0)
    assert.equal(c.current().certain, false)
})
