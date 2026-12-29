import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCalibrationStore, defaultFs } from '../src/calibration/store.js'
import { checkActive, parseArgs } from '../scripts/calibration-check.js'

const cal = () => ({
    schema: 1,
    version: 'v0001',
    game: 'g',
    camera: 'default',
    capturedAt: '2025-03-01T18:00:00Z',
    author: 'op',
    frame: { width: 1920, height: 1080 },
    regions: [
        {
            id: 'r1',
            name: 'A',
            rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
            tickItem: 't',
            states: [{ name: 's', reference: { image: 'r1/s.jpg' } }],
        },
    ],
})
const opts = (extra = {}) => ({ tickItems: { t: false }, cfg: {}, files: [{ path: 'r1/s.jpg', bytes: Buffer.from('img') }], ...extra })
const mk = (fs, clock) => createCalibrationStore({ dir: mkdtempSync(join(tmpdir(), 'cal-')), fs, clock })
const snapshot = (dir) => JSON.stringify(readdirSync(dir, { recursive: true }).sort())

test('versions increase, previous kept and superseded', () => {
    let t = Date.parse('2025-03-02T00:00:00Z')
    const s = mk(defaultFs, () => t)
    assert.equal(s.save(0, 'default', cal(), opts()).version, 'v0001')
    t += 1000
    assert.equal(s.save(0, 'default', cal(), opts()).version, 'v0002')
    const idx = s.readIndex(0, 'default')
    assert.equal(idx.active, 'v0002')
    assert.equal(idx.versions[0].supersededAt, new Date(t).toISOString())
    assert.equal(idx.versions[1].supersededAt, null)
    const a = s.loadActive(0, 'default')
    assert.equal(a.calibration.previousVersion, 'v0001')
    assert.ok(existsSync(join(a.baseDir, 'r1', 's.jpg')))
})

test('validation failure leaves the store untouched', () => {
    const s = mk(defaultFs)
    s.save(0, 'default', cal(), opts())
    const r = s.save(0, 'default', cal(), opts({ tickItems: {} }))
    assert.equal(r.ok, false)
    assert.equal(r.issues[0].code, 'unknown_tick_item')
    assert.equal(s.readIndex(0, 'default').versions.length, 1)
})

test('I/O error mid-save leaves index and earlier versions untouched', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cal-'))
    let failRename = false
    const fs = {
        ...defaultFs,
        renameSync: (a, b) => {
            if (failRename && b.endsWith('index.json')) throw new Error('disk full')
            defaultFs.renameSync(a, b)
        },
    }
    const s = createCalibrationStore({ dir, fs })
    s.save(0, 'default', cal(), opts())
    const cd = join(dir, '0', 'default')
    const before = snapshot(cd)
    const indexBefore = readFileSync(join(cd, 'index.json'), 'utf8')
    failRename = true
    assert.throws(() => s.save(0, 'default', cal(), opts()), /disk full/)
    assert.equal(snapshot(cd), before)
    assert.equal(readFileSync(join(cd, 'index.json'), 'utf8'), indexBefore)
})

test('rejects reference paths outside the version directory', () => {
    const s = mk(defaultFs)
    assert.throws(() => s.save(0, 'default', cal(), opts({ files: [{ path: '../x', bytes: Buffer.alloc(1) }] })), /inside/)
})

test('sweep expires superseded images after retention and keeps the active ones', () => {
    let t = Date.parse('2025-03-02T00:00:00Z')
    const s = mk(defaultFs, () => t)
    s.save(0, 'default', cal(), opts())
    const t1 = t
    t += 1000
    s.save(0, 'default', cal(), opts())
    assert.deepEqual(s.sweep(t + 50_000, 100), [])
    const done = s.sweep(t + 101_000, 100)
    assert.deepEqual(done, [{ instanceId: '0', cameraId: 'default', version: 'v0001' }])
    const v1 = s.load(0, 'default', 'v0001')
    assert.equal(v1.calibration.regions[0].states[0].reference.expired, true)
    assert.equal(existsSync(v1.baseDir), false)
    assert.equal(s.readIndex(0, 'default').versions[0].expired, true)
    assert.ok(existsSync(join(s.loadActive(0, 'default').baseDir, 'r1', 's.jpg')))
    assert.deepEqual(s.sweep(t + 200_000, 100), [])
    void t1
})

test('check reports valid, invalid and none', () => {
    const s = mk(defaultFs)
    const base = { store: s, instanceId: 0, cameraId: 'default', cfg: {}, now: 0 }
    assert.equal(checkActive({ ...base, tickItems: { t: false } }).status, 'none')
    s.save(0, 'default', cal(), opts())
    assert.equal(checkActive({ ...base, tickItems: { t: false } }).status, 'valid')
    const bad = checkActive({ ...base, tickItems: {} })
    assert.equal(bad.status, 'invalid')
    assert.match(bad.lines[1], /A: unknown_tick_item/)
})

test('parseArgs requires a valid instance', () => {
    assert.equal(parseArgs(['--instance', '2']).instance, 2)
    assert.throws(() => parseArgs([]))
    assert.throws(() => parseArgs(['--instance', '0', '--x']))
})
