import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { createBookings } from '../src/gesture/bookings.js'
import { createSessionManager } from '../src/sessions.js'
import { parseArgs } from '../scripts/booking.js'
test('set, get, overwrite and clear a booking team size', () => {
    const b = createBookings({ db: new Database(':memory:'), clock: () => 0 })
    assert.equal(b.get(0), null)
    b.set(0, 6)
    b.set(1, 4)
    assert.equal(b.get(0), 6)
    b.set(0, 5)
    assert.equal(b.get(0), 5)
    b.clear(0)
    assert.equal(b.get(0), null)
    assert.equal(b.get(1), 4)
})
test('rejects non-positive or non-integer sizes; table holds only the three columns', () => {
    const db = new Database(':memory:')
    const b = createBookings({ db })
    assert.throws(() => b.set(0, 0))
    assert.throws(() => b.set(0, 2.5))
    assert.deepEqual(db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name), ['instance', 'team_size', 'set_at'])
})
test('closing a session on reset clears that instance booking only', () => {
    const db = new Database(':memory:')
    const sm = createSessionManager({ db })
    const b = createBookings({ db })
    sm.onState(0, 'reset', 'running')
    b.set(0, 6)
    b.set(1, 3)
    sm.onState(0, 'running', 'reset')
    assert.equal(b.get(0), null)
    assert.equal(b.get(1), 3)
})
test('CLI argument parsing', () => {
    assert.deepEqual(parseArgs(['--instance', '0', '--team-size', '6']), { instance: 0, teamSize: 6 })
    assert.throws(() => parseArgs(['--instance', '0']))
    assert.throws(() => parseArgs(['--team-size', '6']))
    assert.throws(() => parseArgs(['--instance', '0', '--team-size', '0']))
})
