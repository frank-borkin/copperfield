import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { createSharedFolderTranscriber } from '../src/providers/transcriber/shared-folder.js'
import { createCheckpointStore } from '../src/ingest/checkpointStore.js'
import { providerLocality } from '../src/providers/index.js'

const NOW = Date.parse('2030-01-01T00:10:00Z')
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
const line = (startMs, endMs, text, extra = {}) => JSON.stringify({ start: iso(startMs), end: iso(endMs), text, ...extra }) + '\n'

async function setup(overrides = {}) {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'agm-sf-'))
    const rows = []
    const alerts = []
    const segments = []
    const timers = []
    const t = {
        now: NOW,
        provider: null,
    }
    const options = {
        folder: dir,
        pollIntervalSec: 2,
        partialLineTimeoutSec: 10,
        maxLineBytes: 4096,
        maxSegmentChars: 500,
        maxBytesPerPoll: 1 << 20,
        maxSegmentsPerMinute: 100,
        maxFileBytes: 1 << 24,
        malformedThreshold: { count: 2, periodSec: 60 },
        futureToleranceSec: 5,
        clockSamples: 3,
        writeLatencySec: 0,
        maxPlausibleOffsetSec: 3600,
        ...overrides,
    }
    const provider = createSharedFolderTranscriber(options, {
        checkpointStore: createCheckpointStore({ db: new Database(':memory:'), clock: () => t.now }),
        decisionLog: { write: (e) => rows.push(e) },
        sessions: { current: () => '11111111-1111-4111-8111-111111111111' },
        notifyOperator: (kind, instance, detail) => alerts.push({ kind, instance, detail }),
        now: () => t.now,
        setTimeout: (fn, ms) => {
            const h = { fn, ms }
            timers.push(h)
            return h
        },
        clearTimeout: (h) => {
            const i = timers.indexOf(h)
            if (i >= 0) timers.splice(i, 1)
        },
        sessionStartMs: () => NOW - 3600000,
        logger: { error() {} },
    })
    await provider.start(
        { instanceId: 2, transcript: { room: 'Hour to Kill', log: 'room.jsonl', clockOffsetSec: 0 } },
        (s) => segments.push(s)
    )
    const file = path.join(dir, 'room.jsonl')
    return { dir, file, rows, alerts, segments, timers, t, provider }
}

test('registered as a local transcriber', () => {
    assert.equal(providerLocality('transcriber', 'shared-folder'), 'local')
})

test('stamps room and instance from the mapping and hands segments over', async () => {
    const s = await setup()
    await fsp.writeFile(s.file, line(NOW - 3000, NOW - 2000, 'hello', { speaker: 'a', is_playback: false }))
    s.provider.setRunning(true, 2)
    await s.provider.pollNow(2)
    await new Promise((r) => setImmediate(r))
    assert.equal(s.segments.length, 1)
    assert.equal(s.segments[0].room, 'Hour to Kill')
    assert.equal(s.segments[0].instance, 2)
    assert.equal(s.segments[0].isPlayback, false)
    assert.equal(s.timers.length, 1)
    assert.equal(s.timers[0].ms, 2000)
    await s.provider.stop()
})

test('does not poll unless running', async () => {
    const s = await setup()
    await fsp.writeFile(s.file, line(NOW - 3000, NOW - 2000, 'hello'))
    await s.provider.pollNow(2)
    assert.equal(s.segments.length, 0)
    await s.provider.stop()
})

test('malformed lines are logged without content and alert once per breach', async () => {
    const s = await setup()
    await fsp.writeFile(s.file, 'secret one\nsecret two\nsecret three\n')
    s.provider.setRunning(true, 2)
    await s.provider.pollNow(2)
    const mal = s.rows.filter((r) => r.kind === 'transcript_malformed')
    assert.equal(mal.length, 3)
    assert.ok(mal.every((r) => r.reasonCategory === 'not_json' && r.sourceLog === 'room.jsonl' && !r.text))
    assert.equal(s.alerts.filter((a) => a.kind === 'transcript_malformed').length, 1)
    await s.provider.stop()
})

test('future timestamps are low confidence with a transcript_clock row', async () => {
    const s = await setup()
    await fsp.writeFile(s.file, line(NOW - 1000, NOW + 60000, 'later'))
    s.provider.setRunning(true, 2)
    await s.provider.pollNow(2)
    assert.equal(s.segments[0].lowConfidence, true)
    assert.equal(s.segments[0].lowConfidenceReason, 'future_timestamp')
    assert.ok(s.rows.some((r) => r.kind === 'transcript_clock' && r.reasonCategory === 'future_timestamp'))
    await s.provider.stop()
})

test('rate limit drops excess segments with one row per minute', async () => {
    const s = await setup({ maxSegmentsPerMinute: 2 })
    let body = ''
    for (let i = 0; i < 5; i++) body += line(NOW - 5000 + i, NOW - 4000 + i, `t${i}`)
    await fsp.writeFile(s.file, body)
    s.provider.setRunning(true, 2)
    await s.provider.pollNow(2)
    assert.equal(s.segments.length, 2)
    assert.equal(s.rows.filter((r) => r.reasonCategory === 'rate_limited').length, 1)
    await s.provider.stop()
})

test('outage writes one row and one alert, then resumes from the checkpoint', async () => {
    const s = await setup()
    await fsp.writeFile(s.file, line(NOW - 3000, NOW - 2000, 'one'))
    s.provider.setRunning(true, 2)
    await s.provider.pollNow(2)
    await fsp.rm(s.file)
    await s.provider.pollNow(2)
    await s.provider.pollNow(2)
    assert.equal(s.rows.filter((r) => r.kind === 'ingest_failure').length, 1)
    assert.equal(s.alerts.filter((a) => a.kind === 'ingest_failure').length, 1)
    await fsp.writeFile(s.file, line(NOW - 3000, NOW - 2000, 'one') + line(NOW - 1000, NOW - 500, 'two'))
    await s.provider.pollNow(2)
    assert.deepEqual(s.segments.map((x) => x.text), ['one', 'two'])
    await s.provider.stop()
})
