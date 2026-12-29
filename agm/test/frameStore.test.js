import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { createFrameStore } from '../src/frameStore.js'

const SESSION = '123e4567-e89b-42d3-a456-426614174000'

function setup(opts = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'agm-frames-'))
    const db = new Database(':memory:')
    let now = 1_000_000
    const store = createFrameStore({
        db,
        dir,
        frameRetentionSec: 60,
        clock: () => now,
        ...opts,
    })
    return { dir, db, store, advance: (ms) => (now += ms) }
}

test('save writes a file under the session directory and an index row', () => {
    const { dir, store } = setup()
    const id = store.save({ sessionId: SESSION, instance: 0, bytes: Buffer.from('jpg') })
    assert.ok(existsSync(join(dir, SESSION, `${id}.jpg`)))
    const row = store.get(id)
    assert.equal(row.session_id, SESSION)
    assert.equal(row.retain_until, 1_000_000 + 60_000)
    rmSync(dir, { recursive: true })
})

test('save rejects a session id that is not a UUID', () => {
    const { dir, store } = setup()
    assert.throws(() =>
        store.save({ sessionId: '../etc', instance: 0, bytes: Buffer.from('x') })
    )
    assert.throws(() => store.save({ sessionId: null, instance: 0, bytes: Buffer.from('x') }))
    rmSync(dir, { recursive: true })
})

test('text-only mode writes nothing', () => {
    const { dir, db, store } = setup({ decisionMode: 'text-only' })
    const id = store.save({ sessionId: SESSION, instance: 0, bytes: Buffer.from('x') })
    assert.equal(id, null)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM frames').get().n, 0)
    assert.equal(existsSync(join(dir, SESSION)), false)
    rmSync(dir, { recursive: true })
})

test('sweep deletes only expired frames and honours extended retention', () => {
    const { dir, store, advance } = setup()
    const a = store.save({ sessionId: SESSION, instance: 0, bytes: Buffer.from('a') })
    const b = store.save({ sessionId: SESSION, instance: 0, bytes: Buffer.from('b') })
    const c = store.save({ sessionId: SESSION, instance: 0, bytes: Buffer.from('c') })
    store.extendRetention([b], 1_000_000 + 600_000)
    advance(61_000)
    assert.equal(store.sweep(), 2)
    assert.equal(store.get(a), null)
    assert.equal(store.get(c), null)
    assert.ok(existsSync(store.path(b)))
    advance(600_000)
    assert.equal(store.sweep(), 1)
    assert.equal(existsSync(join(dir, SESSION)), false)
    rmSync(dir, { recursive: true, force: true })
})
test('crop is stored only when sent to a model or kept as evidence', () => {
    const { dir, store } = setup()
    const base = { sessionId: SESSION, instance: 0, kind: 'crop', region: 'lock-1', bytes: Buffer.from('c') }
    assert.equal(store.save(base), null)
    const sent = store.save({ ...base, sentToModel: true })
    const ev = store.save({ ...base, evidence: true })
    assert.equal(store.get(sent).kind, 'crop')
    assert.equal(store.get(sent).region, 'lock-1')
    assert.ok(existsSync(join(dir, SESSION, `${ev}.jpg`)))
    rmSync(dir, { recursive: true })
})
test('sweep keeps a crop cited by an unexpired decision entry', () => {
    const { dir, db, store, advance } = setup()
    const keep = store.save({ sessionId: SESSION, instance: 0, kind: 'crop', sentToModel: true, bytes: Buffer.from('k') })
    const drop = store.save({ sessionId: SESSION, instance: 0, kind: 'crop', sentToModel: true, bytes: Buffer.from('d') })
    db.exec('CREATE TABLE decisions (frame_ids TEXT, expires_at TEXT)')
    db.prepare('INSERT INTO decisions VALUES (?, ?)').run(JSON.stringify([keep]), new Date(1_000_000 + 900_000).toISOString())
    advance(61_000)
    assert.equal(store.sweep(), 1)
    assert.equal(store.get(drop), null)
    assert.ok(store.get(keep))
    rmSync(dir, { recursive: true, force: true })
})
test('eraseSession deletes the session crops with its frames', async () => {
    const { createErasure } = await import('../src/erasure.js')
    const { dir, db, store } = setup()
    const f = store.save({ sessionId: SESSION, instance: 0, bytes: Buffer.from('f') })
    const c = store.save({ sessionId: SESSION, instance: 0, kind: 'crop', region: 'r', sentToModel: true, bytes: Buffer.from('c') })
    const cropPath = store.path(c)
    const res = createErasure({ db, frameStore: store, framesDir: dir }).eraseSession({ sessionId: SESSION })
    assert.equal(res.status, 'complete')
    assert.equal(res.framesDeleted, 2)
    assert.equal(existsSync(cropPath), false)
    assert.equal(store.get(f), null)
    assert.equal(store.get(c), null)
    rmSync(dir, { recursive: true, force: true })
})
