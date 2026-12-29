import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readOnlyFs } from '../src/ingest/readOnlyFs.js'
import { readBatch, segmentIdOf, prepareSegments } from '../src/ingest/lineReader.js'

function setup() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lr-')))
    const cfg = {
        root, rel: 'a.jsonl', instance: 'i0', rotatedGlob: 'a.*.jsonl',
        maxBytesPerPoll: 1000, maxLineBytes: 50, maxFileBytes: 1e6, partialLineTimeoutSec: 10,
        alerted: new Set(),
    }
    return { root, cfg, file: path.join(root, 'a.jsonl') }
}
const run = (cfg, cp, nowMs = 0) => readBatch({ fs: readOnlyFs, cfg, cp, nowMs })
const texts = (r) => r.lines.map((l) => l.bytes.toString())

test('reads complete lines, strips CR, leaves unterminated tail, then times it out', async () => {
    const { cfg, file } = setup()
    fs.writeFileSync(file, 'one\r\ntwo\nthr')
    let r = await run(cfg, null, 1000)
    assert.deepEqual(texts(r), ['one', 'two'])
    assert.equal(r.cp.offset, 9)
    assert.equal(r.cp.partialLen, 3)
    r = await run(cfg, r.cp, 5000)
    assert.equal(r.lines.length, 0)
    assert.equal(r.cp.partialSinceMs, 1000)
    r = await run(cfg, r.cp, 12000)
    assert.deepEqual(r.malformed, [{ offset: 9, reason: 'partial_timeout' }])
    assert.equal(r.cp.offset, 12)
})

test('growing past 256 bytes keeps the same file identity', async () => {
    const { cfg, file } = setup()
    fs.writeFileSync(file, 'ab\n')
    let r = await run(cfg, null)
    fs.appendFileSync(file, 'x'.repeat(40) + '\n'.repeat(1) + 'y'.repeat(300).replace(/y{50}/g, '$&\n'))
    r = await run(cfg, r.cp)
    assert.equal(r.rotated, false)
})

test('oversize lines are discarded across polls without parsing', async () => {
    const { cfg, file } = setup()
    cfg.maxBytesPerPoll = 70
    fs.writeFileSync(file, 'x'.repeat(200) + '\nok\n')
    let r = await run(cfg, null)
    assert.equal(r.malformed[0].reason, 'oversize')
    assert.equal(r.lines.length, 0)
    assert.equal(r.cp.skippingOversize, true)
    for (let i = 0; i < 5 && r.lines.length === 0; i++) r = await run(cfg, r.cp)
    assert.deepEqual(texts(r), ['ok'])
    assert.equal(r.cp.skippingOversize, false)
})

test('truncation resets offset to 0', async () => {
    const { cfg, file } = setup()
    fs.writeFileSync(file, 'aaaa\nbbbb\n')
    let r = await run(cfg, null)
    fs.writeFileSync(file, 'c\n')
    r = await run(cfg, r.cp)
    assert.equal(r.truncated, true)
    assert.deepEqual(texts(r), ['c'])
})

test('rotation finishes the previous file before the new one', async () => {
    const { root, cfg, file } = setup()
    fs.writeFileSync(file, 'a1\n')
    let r = await run(cfg, null)
    fs.appendFileSync(file, 'a2\n')
    fs.renameSync(file, path.join(root, 'a.1.jsonl'))
    fs.writeFileSync(file, 'b1\n')
    r = await run(cfg, r.cp)
    assert.equal(r.rotated, true)
    assert.deepEqual(texts(r), ['a2', 'b1'])
    assert.equal(r.cp.offset, 3)
})

test('file_too_large is raised once per identity', async () => {
    const { cfg, file } = setup()
    cfg.maxFileBytes = 2
    fs.writeFileSync(file, 'abc\n')
    let r = await run(cfg, null)
    assert.equal(r.alerts.length, 1)
    r = await run(cfg, r.cp)
    assert.equal(r.alerts.length, 0)
})

test('symlink outside root is refused', async () => {
    const { cfg, file, root } = setup()
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'out-'))
    fs.writeFileSync(path.join(outside, 'x'), 'a\n')
    fs.symlinkSync(path.join(outside, 'x'), file)
    const r = await run(cfg, null)
    assert.equal(r.failure, 'outside_root')
    assert.equal(r.lines.length, 0)
    assert.ok(root)
})

test('prepareSegments dedups, drops pre-session history and applies recovery filters', () => {
    const seg = (s, e, t) => ({ segment: { start: s, end: e, text: t } })
    const parsed = [
        seg('2024-01-01T00:00:00Z', '2024-01-01T00:00:01Z', 'old'),
        seg('2024-01-01T00:10:00Z', '2024-01-01T00:10:01Z', 'seen'),
        seg('2024-01-01T00:20:00Z', '2024-01-01T00:20:01Z', 'new'),
    ]
    const seenId = segmentIdOf({ room: 'r', instance: 'i0', start: parsed[1].segment.start, end: parsed[1].segment.end, text: 'seen' })
    const base = Date.parse('2024-01-01T00:05:00Z')
    const r = prepareSegments({
        parsed, room: 'r', instance: 'i0', logKey: 'k', seen: (_k, id) => id === seenId,
        adjust: (ms) => ms, sessionStartMs: base, nowMs: Date.parse('2024-01-01T00:30:00Z'),
        recovering: true, lastActionMs: null, maxAgeMs: 120000,
    })
    assert.equal(r.preSessionCount, 1)
    assert.equal(r.duplicateCount, 1)
    assert.equal(r.segments.length, 1)
    assert.equal(r.segments[0].history, true)
    assert.equal(r.seenRows.length, 2)
    assert.equal(segmentIdOf({ room: 'r', instance: 'i', start: 'a', end: 'b', text: 'c' }).length, 32)
})
