import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { createDecisionLog } from '../src/decisionLog.js'
import { createRedactor } from '../src/redactor.js'

const SESSION = '123e4567-e89b-42d3-a456-426614174000'
const DAY = 86_400_000

function setup(opts = {}) {
    let now = Date.parse('2025-01-01T12:00:00Z')
    const db = new Database(':memory:')
    const log = createDecisionLog({
        db,
        redactor: createRedactor({ enabled: true }),
        logRetentionDays: 30,
        transcriptRetentionDays: 7,
        clock: () => now,
        ...opts,
    })
    return { db, log, advance: (ms) => (now += ms), now: () => now }
}

test('write requires a session id, and null only for allowed kinds', () => {
    const { log } = setup()
    assert.throws(() => log.write({ kind: 'action', instance: 0 }), /sessionId is required/)
    assert.throws(() => log.write({ kind: 'action', instance: 0, sessionId: null }), /needs a session id/)
    assert.throws(() => log.write({ kind: 'action', instance: 0, sessionId: 'nope' }), /invalid session id/)
    assert.ok(log.write({ kind: 'refusal', instance: 0, sessionId: null, reason: 'x' }) > 0)
})

test('read returns entries in chronological order with mode and vision_enabled', () => {
    const { log, advance } = setup()
    log.write({ kind: 'no_action', instance: 0, sessionId: SESSION, reason: 'b', ts: Date.parse('2025-01-01T12:00:05Z') })
    log.write({ kind: 'no_action', instance: 0, sessionId: SESSION, reason: 'a', ts: Date.parse('2025-01-01T12:00:01Z') })
    log.write({ kind: 'no_action', instance: 1, sessionId: SESSION, reason: 'other' })
    advance(0)
    const rows = log.read(0, {})
    assert.deepEqual(rows.map((r) => r.reason), ['a', 'b'])
    assert.equal(rows[0].mode, 'cloud')
    assert.equal(rows[0].vision_enabled, 1)
})

test('transcript and rationale are redacted and secrets scrubbed before insert', () => {
    const { log } = setup({ secrets: ['sk-secret-123'] })
    log.write({
        kind: 'action',
        instance: 0,
        sessionId: SESSION,
        action: 'clue',
        transcript: 'mail me at kid@example.com',
        rationale: 'call 07700 900123',
        reason: 'failed with key sk-secret-123',
        frameIds: ['f1'],
    })
    const [row] = log.read(0)
    assert.equal(row.transcript, 'mail me at [EMAIL]')
    assert.equal(row.rationale, 'call [PHONE]')
    assert.equal(row.reason, 'failed with key [REDACTED]')
    assert.deepEqual(row.frame_ids, ['f1'])
})

test('sweep nulls expired transcripts, keeps other fields, then deletes expired rows', () => {
    const { log, advance } = setup()
    log.write({ kind: 'action', instance: 0, sessionId: SESSION, action: 'clue', text: 'hint', transcript: 'hello there' })
    advance(8 * DAY)
    assert.deepEqual(log.sweep(), { transcriptsCleared: 1, deleted: 0 })
    const [row] = log.read(0)
    assert.equal(row.transcript, null)
    assert.equal(row.text, 'hint')
    advance(23 * DAY)
    assert.deepEqual(log.sweep(), { transcriptsCleared: 0, deleted: 1 })
    assert.equal(log.read(0).length, 0)
})

test('log survives closing and reopening the database file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'agm-log-')), 'agm.db')
    const first = new Database(file)
    createDecisionLog({ db: first, logRetentionDays: 1, transcriptRetentionDays: 1 }).write({
        kind: 'no_action',
        instance: 0,
        sessionId: SESSION,
        reason: 'persisted',
    })
    first.close()
    const second = new Database(file)
    const log = createDecisionLog({ db: second, logRetentionDays: 1, transcriptRetentionDays: 1 })
    assert.equal(log.read(0)[0].reason, 'persisted')
    second.close()
})

test('startup row records mode, decision mode, provider and local endpoint host', () => {
    const { db, log } = setup({ mode: 'local', decisionMode: 'text-only' })
    log.writeStartup({ providerKind: 'local-openai-compatible', endpointHost: '127.0.0.1' })
    const row = db.prepare("SELECT * FROM decisions WHERE kind = 'startup'").get()
    assert.equal(row.mode, 'local')
    assert.equal(row.vision_enabled, 0)
    assert.equal(row.session_id, null)
    assert.deepEqual(JSON.parse(row.provider_info), {
        mode: 'local',
        decisionMode: 'text-only',
        providerKind: 'local-openai-compatible',
        endpointHost: '127.0.0.1',
    })
})

const REQUEST = '223e4567-e89b-42d3-a456-426614174001'

test('gesture_request stores counts, source, id and outcome only', () => {
    const { log } = setup()
    const base = {
        kind: 'gesture_request',
        instance: 0,
        sessionId: SESSION,
        peopleDetected: 4,
        peopleAtHead: 2,
        requestSource: 'gesture',
        requestId: REQUEST,
        outcome: 'sent',
    }
    log.write(base)
    const [row] = log.read(0)
    assert.equal(row.people_detected, 4)
    assert.equal(row.people_at_head, 2)
    assert.equal(row.request_id, REQUEST)
    assert.equal(row.outcome, 'sent')
    assert.equal(row.transcript, null)
    assert.deepEqual(row.frame_ids, [])

    for (const extra of [
        { transcript: 'hi' },
        { rationale: 'why' },
        { reason: 'because' },
        { frameIds: ['f1'] },
        { keypoints: [[1, 2]] },
    ]) {
        assert.throws(() => log.write({ ...base, ...extra }), /may not set/)
    }
    assert.throws(() => log.write({ ...base, outcome: 'bogus' }), /outcome/)
    assert.throws(() => log.write({ ...base, reasonCategory: 'started' }), /reasonCategory/)
})

test('gesture and region kinds enforce their vocabularies', () => {
    const { log } = setup()
    log.write({ kind: 'gesture_state', instance: 0, sessionId: SESSION, reasonCategory: 'restarted' })
    log.write({ kind: 'region_tick', instance: 0, sessionId: SESSION, outcome: 'confirmed', region: 'safe' })
    log.write({ kind: 'region_forward', instance: 0, sessionId: SESSION, reasonCategory: 'both', frameIds: ['a'] })
    assert.throws(() => log.write({ kind: 'gesture_state', instance: 0, sessionId: SESSION, reasonCategory: 'x' }))
    assert.throws(() => log.write({ kind: 'region_tick', instance: 0, sessionId: SESSION, outcome: 'started' }))
    assert.throws(() => log.write({ kind: 'region_occlusion', instance: 0, sessionId: SESSION }))
    assert.throws(() => log.write({ kind: 'no_action', instance: 0, sessionId: SESSION, outcome: 'sent' }))
})

test('operator is set only on calibration_saved and region_drift override; calibration_saved has a null session', () => {
    const { log } = setup()
    log.write({ kind: 'calibration_saved', instance: 0, sessionId: null, regionVersion: 3, operator: 'sam' })
    assert.equal(log.read(0)[0].operator, 'sam')
    assert.equal(log.read(0)[0].region_version, 3)
    assert.throws(() => log.write({ kind: 'calibration_saved', instance: 0, sessionId: SESSION, operator: 'sam' }))
    log.write({ kind: 'region_drift', instance: 0, sessionId: SESSION, reasonCategory: 'override', operator: 'sam' })
    assert.throws(() =>
        log.write({ kind: 'region_drift', instance: 0, sessionId: SESSION, reasonCategory: 'detected', operator: 'sam' })
    )
    assert.throws(() => log.write({ kind: 'action', instance: 0, sessionId: SESSION, operator: 'sam' }))
})

test('request_source on action rows accepts voice or gesture only', () => {
    const { log } = setup()
    log.write({ kind: 'action', instance: 0, sessionId: SESSION, action: 'clue', requestSource: 'voice' })
    log.write({ kind: 'action', instance: 0, sessionId: SESSION, action: 'clue', requestSource: 'gesture', requestId: REQUEST })
    assert.throws(() => log.write({ kind: 'action', instance: 0, sessionId: SESSION, requestSource: 'other' }))
    assert.throws(() => log.write({ kind: 'no_action', instance: 0, sessionId: SESSION, requestSource: 'voice' }))
})

test('gesture and region columns are added to an existing database', () => {
    const db = new Database(':memory:')
    db.exec(`CREATE TABLE decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, session_id TEXT,
        instance INTEGER, kind TEXT NOT NULL, action TEXT, item TEXT, text TEXT, frame_ids TEXT, transcript TEXT,
        rationale TEXT, reason TEXT, provider_info TEXT, mode TEXT NOT NULL, vision_enabled INTEGER NOT NULL,
        transcript_expires_at TEXT NOT NULL, expires_at TEXT NOT NULL)`)
    const log = createDecisionLog({ db, logRetentionDays: 30, transcriptRetentionDays: 7 })
    log.write({ kind: 'region_occlusion', instance: 0, sessionId: SESSION, reasonCategory: 'prolonged', region: 'r' })
    assert.equal(log.read(0)[0].region, 'r')
})
