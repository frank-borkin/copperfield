import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'

import { createCheckpointStore } from '../src/ingest/checkpointStore.js'

const cp = (over = {}) => ({
    logKey: 'a:room1.jsonl',
    instance: 'a',
    identity: { dev: 1, ino: 2, headHash: 'abc' },
    offset: 100,
    partialLen: 5,
    partialSinceMs: 1234,
    skippingOversize: true,
    malformedCount: 3,
    ...over,
})

test('load reports missing, then returns a committed checkpoint with its seen rows', () => {
    const db = new Database(':memory:')
    const store = createCheckpointStore({ db })
    assert.deepEqual(store.load('a:room1.jsonl'), { state: 'missing', cp: null })
    store.commit(cp(), [{ segmentId: 's1', startMs: 10, sessionId: 'sess' }])
    assert.deepEqual(store.load('a:room1.jsonl'), { state: 'ok', cp: cp() })
    assert.equal(store.seen('a:room1.jsonl', 's1'), true)
    assert.equal(store.seen('a:room1.jsonl', 's2'), false)
    assert.equal(store.seen('other', 's1'), false)
})

test('commit is atomic: a failing seen row leaves no checkpoint', () => {
    const db = new Database(':memory:')
    const store = createCheckpointStore({ db })
    assert.throws(() => store.commit(cp(), [{ segmentId: 's1', startMs: 1 }, { segmentId: 's2', startMs: NaN }]))
    assert.equal(store.load('a:room1.jsonl').state, 'missing')
    db.prepare('DROP TABLE ingest_seen').run()
    assert.throws(() => store.commit(cp(), [{ segmentId: 's1', startMs: 1 }]))
    assert.equal(store.load('a:room1.jsonl').state, 'missing')
})

test('a corrupt checkpoint row reads as unreadable', () => {
    const db = new Database(':memory:')
    const store = createCheckpointStore({ db })
    store.commit(cp())
    db.prepare("UPDATE ingest_checkpoints SET offset = 'garbage'").run()
    assert.deepEqual(store.load('a:room1.jsonl'), { state: 'unreadable', cp: null })
})

test('prune removes only rows older than the retention period', () => {
    const db = new Database(':memory:')
    const store = createCheckpointStore({ db })
    store.commit(cp(), [
        { segmentId: 'old', startMs: 100 },
        { segmentId: 'new', startMs: 900 },
    ])
    assert.equal(store.prune(1000, 500), 1)
    assert.equal(store.seen('a:room1.jsonl', 'old'), false)
    assert.equal(store.seen('a:room1.jsonl', 'new'), true)
})
