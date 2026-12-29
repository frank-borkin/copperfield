import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { createLogAdapter, start, StartupRefusal, EXIT_CONFIG } from '../index.js'

const SESSION = '3f2b8c1e-5d4a-4b6c-9e7f-0a1b2c3d4e5f'

function adapterWith({ current = () => null } = {}) {
    const written = []
    const skipped = []
    const retention = []
    const adapter = createLogAdapter({
        decisionLog: { write: (e) => (written.push(e), written.length) },
        sessions: { current },
        frameStore: {
            extendRetention: (ids, until) => retention.push([ids, until]),
            markSentToModel: () => {},
        },
        logRetentionDays: 1,
        clock: () => 1000,
        stderr: (line) => skipped.push(line),
    })
    return { adapter, written, skipped, retention }
}

test('adapter fills the session id from the instance', () => {
    const { adapter, written } = adapterWith({ current: (i) => (i === 2 ? SESSION : null) })
    adapter.write({ kind: 'transcriber_failure', instance: 2, reason: 'process_exit' })
    assert.equal(written[0].sessionId, SESSION)
})

test('adapter skips a session-bound kind with no session instead of throwing', () => {
    const { adapter, written, skipped } = adapterWith()
    assert.equal(adapter.write({ kind: 'capture_failure', instance: 1, text: 'secret words' }), null)
    assert.equal(written.length, 0)
    assert.equal(skipped.length, 1)
    assert.ok(!skipped[0].includes('secret words'))
})

test('adapter writes null-session kinds and turns a redaction error into a reason', () => {
    const { adapter, written } = adapterWith({ current: () => SESSION })
    adapter.write({ kind: 'refusal', sessionId: null, reason: 'x' })
    adapter.write({ kind: 'redaction_failure', segmentId: 's1', error: 'TypeError', instance: 0 })
    assert.equal(written[0].sessionId, null)
    assert.equal(written[1].reason, 'TypeError')
    assert.equal(written[1].sessionId, SESSION)
})

test('adapter keeps cited frames for the log retention period', () => {
    const { adapter, retention } = adapterWith({ current: () => SESSION })
    adapter.write({ kind: 'action', instance: 0, frameIds: ['f1'] })
    assert.deepEqual(retention, [[['f1'], 1000 + 86_400_000]])
})

test('start refuses with exit code 78 and writes one refusal row per issue', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agm-index-'))
    try {
        writeFileSync(join(dir, 'agm.json'), JSON.stringify({ serverUrl: 'http://localhost:1', instances: [] }))
        const dbPath = join(dir, 'agm.db')
        const lines = []
        await assert.rejects(
            start({
                env: { AGM_SHARED_SECRET: 'shh' },
                configDir: dir,
                dbPath,
                framesDir: join(dir, 'frames'),
                stderr: (l) => lines.push(l),
            }),
            (err) => err instanceof StartupRefusal && err.exitCode === EXIT_CONFIG
        )
        const db = new Database(dbPath, { readonly: true })
        const rows = db.prepare("SELECT session_id, reason FROM decisions WHERE kind = 'refusal'").all()
        db.close()
        assert.ok(rows.length > 0)
        assert.ok(rows.every((r) => r.session_id === null))
        assert.equal(rows.length, lines.length)
        assert.ok(lines.some((l) => l.includes('logRetentionDays')))
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})
