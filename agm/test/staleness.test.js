import test from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { createNotifyOperator } from '../src/ingest/notifyOperator.js'
import { createStalenessMonitor } from '../src/ingest/staleness.js'

const SID = '11111111-1111-4111-8111-111111111111'
const quiet = { error() {}, warn() {} }

function harness({ stalenessSec = 10, files = {}, logRetentionDays = 30 } = {}) {
    let now = 1_000_000
    const rows = []
    const alerts = []
    const posts = []
    const monitor = createStalenessMonitor({
        stalenessSec,
        logRetentionDays,
        notifyOperator: (k, i, d) => alerts.push([k, i, d]),
        decisionLog: { write: (e) => rows.push(e) },
        sessions: { current: () => SID },
        fs: {
            readdir: async () => Object.keys(files),
            stat: async (p) => files[p.split('/').pop()],
        },
        logPaths: new Map([[1, '/shared/room1.log']]),
        logger: quiet,
        clock: () => now,
    })
    return { monitor, rows, alerts, posts, advance: (ms) => (now += ms) }
}

test('notifyOperator writes a row, logs and posts kind, instance and time only', async () => {
    const rows = []
    const posts = []
    const errors = []
    const notify = createNotifyOperator({
        decisionLog: { write: (e) => rows.push(e) },
        sessions: { current: () => SID },
        webhookUrl: 'https://example.test/hook',
        fetchFn: async (url, init) => posts.push([url, JSON.parse(init.body)]),
        logger: { error: (m) => errors.push(m), warn() {} },
        clock: () => 0,
    })
    notify('transcript_stale', 2, 'secret detail')
    await new Promise((r) => setImmediate(r))
    assert.equal(rows[0].kind, 'agm_alert')
    assert.equal(rows[0].action, 'transcript_stale')
    assert.equal(errors.length, 1)
    assert.deepEqual(posts[0][1], { kind: 'transcript_stale', instance: 2, time: '1970-01-01T00:00:00.000Z' })
})

test('notifyOperator without a session skips the row but still posts', async () => {
    const rows = []
    const posts = []
    const notify = createNotifyOperator({
        decisionLog: { write: (e) => rows.push(e) },
        sessions: { current: () => null },
        webhookUrl: 'https://example.test/hook',
        fetchFn: async () => posts.push(1),
        logger: quiet,
    })
    notify('transcript_retention', 1)
    assert.equal(rows.length, 0)
    assert.equal(posts.length, 1)
})

test('stale alert fires once per period, counting from the timer start', () => {
    const h = harness()
    h.monitor.timerStarted(1)
    h.advance(10_000)
    h.monitor.check()
    assert.equal(h.alerts.length, 0)
    h.advance(1)
    h.monitor.check()
    h.monitor.check()
    assert.equal(h.alerts.length, 1)
    assert.equal(h.rows.filter((r) => r.kind === 'transcript_stale').length, 1)
})

test('a valid segment writes transcript_recovered and re-arms the alert', () => {
    const h = harness()
    h.monitor.timerStarted(1)
    h.advance(11_000)
    h.monitor.check()
    h.monitor.validSegment(1)
    assert.equal(h.rows.at(-1).kind, 'transcript_recovered')
    h.advance(11_000)
    h.monitor.check()
    assert.equal(h.alerts.length, 2)
})

test('no staleness while the timer is not running', () => {
    const h = harness()
    h.monitor.timerStarted(1)
    h.monitor.timerStopped(1)
    h.advance(60_000)
    h.monitor.check()
    assert.equal(h.alerts.length, 0)
})

test('property: alerts equal the number of stale periods', () => {
    fc.assert(
        fc.property(fc.array(fc.integer({ min: 0, max: 30 }), { maxLength: 30 }), (gaps) => {
            const h = harness({ stalenessSec: 10 })
            h.monitor.timerStarted(1)
            let expected = 0
            for (const g of gaps) {
                h.advance(g * 1000)
                const before = h.alerts.length
                h.monitor.check()
                if (g > 10 && before === h.alerts.length - 1) expected += 1
                h.monitor.validSegment(1)
            }
            assert.equal(h.alerts.length, gaps.filter((g) => g > 10).length)
            assert.equal(h.alerts.length, expected)
        })
    )
})

test('retention alert uses the oldest matching file once, birthtime with mtime fallback, read-only', async () => {
    const day = 86_400_000
    const h = harness({
        files: {
            'room1.log': { isFile: true, birthtimeMs: 1_000_000 - 5 * day, mtimeMs: 1_000_000 },
            'room1.log.1': { isFile: true, birthtimeMs: 0, mtimeMs: 1_000_000 - 40 * day },
            'other.log': { isFile: true, birthtimeMs: 1, mtimeMs: 1 },
        },
    })
    await h.monitor.checkRetention()
    await h.monitor.checkRetention()
    assert.equal(h.alerts.filter((a) => a[0] === 'transcript_retention').length, 1)
})

test('no retention alert when the oldest file is within the limit', async () => {
    const h = harness({
        files: { 'room1.log': { isFile: true, birthtimeMs: 1_000_000 - 1000, mtimeMs: 1_000_000 } },
    })
    await h.monitor.checkRetention()
    assert.equal(h.alerts.length, 0)
})
