import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { createDecisionLog } from '../src/decisionLog.js'
import { createSessionManager } from '../src/sessions.js'
import { createProgress } from '../src/progress.js'
import { createInstanceView } from '../src/stateMirror.js'
import { createRedactor } from '../src/redactor.js'
import { BlockedRequestError } from '../src/localHostGuard.js'
import { evaluate, mayAct, gateReason, createEngineState, applyMirrorEvents } from '../src/decisionEngine.js'

const library = {
    name: 'Test Game',
    tickItems: { Lock: {}, Safe: {} },
    clues: { General: ['Look around'], Locks: ['Try the lock'] },
}

function setup({ mode = 'cloud', decisionMode = 'vision', assess, viewState = 'running', log } = {}) {
    const db = new Database(':memory:')
    let t = 1_000_000
    const clock = () => t
    const realLog = createDecisionLog({
        db,
        logRetentionDays: 30,
        transcriptRetentionDays: 7,
        mode,
        decisionMode,
        clock,
    })
    const sessions = createSessionManager({ db, clock })
    const sent = []
    const sender = {
        sendClue: (i, text) => sent.push(['clue', i, text]),
        sendAudioClue: (i, p) => sent.push(['audioclue', i, p]),
        sendTick: (i, item, v) => sent.push(['tick', i, item, v]),
    }
    const view = { ...createInstanceView(), state: viewState }
    const ctx = {
        instance: 0,
        cfg: { enabled: true, puzzles: { Lock: { stages: [{ category: 'Locks', text: 'Try the lock' }] } } },
        config: {
            mode,
            decisionMode,
            minClueGapSec: 60,
            defaultStallSec: 120,
            selection: { maxFrames: 2, maxTranscriptSec: 60, everyNthFrame: 1 },
            redaction: { enabled: true },
        },
        view,
        progress: createProgress(),
        library,
        synced: true,
        engineState: createEngineState(),
        runningSinceMs: t,
        frames: [{ id: 'f1', bytes: Buffer.from('x'), capturedAtMs: t }],
    }
    const calls = []
    const cloud = {
        assess: async (req) => {
            calls.push(req)
            return assess ? assess(req) : { completed: [], askedForHelp: false, rationale: 'none' }
        },
    }
    const deps = {
        sender,
        log: log ?? realLog,
        cloud,
        clock,
        sessions,
        redactor: createRedactor({}),
        onError: () => {},
    }
    return { db, ctx, deps, sent, calls, sessions, realLog, advance: (ms) => (t += ms) }
}

const rows = (db) => db.prepare('SELECT * FROM decisions ORDER BY id').all()

test('mayAct is true only when synced, enabled, unpaused and running', () => {
    const view = { state: 'running', paused: false }
    assert.equal(mayAct(view, { enabled: true }, true), true)
    assert.equal(mayAct(view, { enabled: true }, false), false)
    assert.equal(mayAct(view, { enabled: false }, true), false)
    assert.equal(mayAct({ ...view, paused: true }, { enabled: true }, true), false)
    assert.equal(mayAct({ ...view, state: 'intro' }, { enabled: true }, true), false)
    assert.equal(mayAct({ ...view, agmEnabled: false }, { enabled: true }, true), false)
    assert.equal(gateReason({ state: 'running' }, { enabled: true }, false), 'unsynced')
})

test('unsynced writes one null-session row per change of reason and sends nothing', async () => {
    const s = setup()
    s.ctx.synced = false
    await evaluate(s.ctx, s.deps)
    await evaluate(s.ctx, s.deps)
    s.ctx.synced = true
    s.ctx.cfg.enabled = false
    await evaluate(s.ctx, s.deps)
    const r = rows(s.db)
    assert.deepEqual(r.map((x) => x.kind), ['unsynced', 'disabled'])
    assert.ok(r.every((x) => x.session_id === null))
    assert.equal(s.calls.length, 0)
})

test('a non-running instance writes no entry and makes no model call', async () => {
    const s = setup({ viewState: 'intro' })
    const out = await evaluate(s.ctx, s.deps)
    assert.equal(out.outcome, 'not_running')
    assert.equal(rows(s.db).length, 0)
    assert.equal(s.calls.length, 0)
})

test('a completed item is ticked once, logged with the session id before the send', async () => {
    const s = setup({ assess: () => ({ completed: ['Lock', 'Bogus'], askedForHelp: false, rationale: 'lock open' }) })
    const order = []
    s.deps.sender.sendTick = (i, item, v) => order.push(['send', rows(s.db).length, item, v])
    const out = await evaluate(s.ctx, s.deps)
    assert.deepEqual(out.actions, [{ action: 'tickitem', item: 'Lock' }])
    assert.deepEqual(order, [['send', 1, 'Lock', true]])
    const r = rows(s.db).filter((x) => x.kind === 'action')
    assert.equal(r.length, 1)
    assert.equal(r[0].session_id, s.sessions.current(0))
    assert.match(r[0].session_id, /^[0-9a-f-]{36}$/)
    // Second evaluation does not tick again.
    await evaluate(s.ctx, s.deps)
    assert.equal(s.sent.length + order.length, 1)
})

test('a reversed item is never re-ticked', async () => {
    const s = setup({ assess: () => ({ completed: ['Lock'], askedForHelp: false, rationale: 'r' }) })
    s.ctx.progress.reversed.add('Lock')
    await evaluate(s.ctx, s.deps)
    assert.equal(s.sent.length, 0)
})

test('a stalled puzzle gets its next stage as a clue, then the gap blocks another', async () => {
    const s = setup()
    s.advance(121_000)
    const out = await evaluate(s.ctx, s.deps)
    assert.deepEqual(s.sent, [['clue', 0, 'Try the lock']])
    assert.equal(out.outcome, 'action')
    s.advance(10_000)
    await evaluate(s.ctx, s.deps)
    assert.equal(s.sent.length, 1)
    assert.ok(rows(s.db).some((x) => x.kind === 'no_action' && x.reason === 'clue_gap'))
})

test('a human clue inside the gap blocks an AGM clue', async () => {
    const s = setup()
    s.advance(121_000)
    s.ctx.progress.lastClueAtMs = 1_000_000 + 120_000
    await evaluate(s.ctx, s.deps)
    assert.equal(s.sent.length, 0)
})

test('askedForHelp is ignored without player speech', async () => {
    const s = setup({ assess: () => ({ completed: [], askedForHelp: true, rationale: 'r' }) })
    await evaluate(s.ctx, s.deps)
    assert.equal(s.sent.length, 0)
    assert.equal(rows(s.db).at(-1).reason, 'no_clue_due')
})

test('paused sends nothing and makes no model call', async () => {
    const s = setup()
    s.ctx.view.paused = true
    s.advance(500_000)
    const out = await evaluate(s.ctx, s.deps)
    assert.equal(out.outcome, 'paused')
    assert.equal(s.sent.length, 0)
    assert.equal(s.calls.length, 0)
})

test('model failure logs cloud_failure in cloud mode and model_failure in local mode', async () => {
    for (const [mode, kind] of [['cloud', 'cloud_failure'], ['local', 'model_failure']]) {
        const s = setup({ mode, assess: () => Promise.reject(new Error('boom')) })
        s.advance(500_000)
        const out = await evaluate(s.ctx, s.deps)
        assert.equal(out.outcome, kind)
        assert.equal(rows(s.db).at(-1).kind, kind)
        assert.equal(s.sent.length, 0)
    }
})

test('invalid model output and timeouts take no action', async () => {
    const bad = setup({ assess: () => ({ completed: 'Lock' }) })
    assert.equal((await evaluate(bad.ctx, bad.deps)).outcome, 'cloud_failure')
    const slow = setup({ assess: () => new Promise(() => {}) })
    slow.deps.modelTimeoutMs = 20
    assert.equal((await evaluate(slow.ctx, slow.deps)).outcome, 'cloud_failure')
    assert.equal(slow.sent.length, 0)
})

test('BlockedRequestError logs blocked_request with the host', async () => {
    const s = setup({ mode: 'local', assess: () => Promise.reject(new BlockedRequestError('evil.example', 'not_allowlisted')) })
    const out = await evaluate(s.ctx, s.deps)
    assert.equal(out.outcome, 'blocked_request')
    const r = rows(s.db).at(-1)
    assert.equal(r.kind, 'blocked_request')
    assert.match(r.reason, /evil\.example/)
    assert.equal(s.sent.length, 0)
})

test('text-only requests carry no frames and log vision_enabled 0', async () => {
    const s = setup({ decisionMode: 'text-only' })
    await evaluate(s.ctx, s.deps)
    assert.deepEqual(s.calls[0].frames, [])
    assert.equal(s.calls[0].visionEnabled, false)
    assert.ok(rows(s.db).every((x) => x.vision_enabled === 0))
})

test('log write failures do not crash the engine and block the send', async () => {
    const errors = []
    const failing = { write() { throw new Error('disk full') } }
    const s = setup({
        log: failing,
        assess: () => ({ completed: ['Lock'], askedForHelp: false, rationale: 'r' }),
    })
    s.deps.onError = (e) => errors.push(e.message)
    const out = await evaluate(s.ctx, s.deps)
    assert.equal(s.sent.length, 0)
    assert.equal(out.actions.length, 0)
    assert.ok(errors.includes('disk full'))
    assert.equal(s.ctx.progress.ticked.has('Lock'), false)
})

test('a send that throws is logged and does not update progress', async () => {
    const s = setup({ assess: () => ({ completed: ['Lock'], askedForHelp: false, rationale: 'r' }) })
    s.deps.sender.sendTick = () => {
        throw new Error('socket closed')
    }
    const out = await evaluate(s.ctx, s.deps)
    assert.equal(out.actions.length, 0)
    assert.equal(s.ctx.progress.ticked.has('Lock'), false)
    assert.ok(rows(s.db).some((x) => x.kind === 'error' && x.reason === 'send_failed'))
})

test('a running instance with no obtainable session id sends nothing', async () => {
    const s = setup({ assess: () => ({ completed: ['Lock'], askedForHelp: false, rationale: 'r' }) })
    s.deps.sessions = { current: () => null }
    const out = await evaluate(s.ctx, s.deps)
    assert.equal(out.outcome, 'no_session')
    assert.equal(s.sent.length, 0)
    assert.equal(s.calls.length, 0)
})

test('audio clue and state events from the mirror reach the audio context; audio clues count for the gap', () => {
    const calls = []
    const audioContext = {
        onAudioClue: (...a) => calls.push(['clue', ...a]),
        onStateChange: (...a) => calls.push(['state', ...a]),
        onIntroStart: (...a) => calls.push(['intro', ...a]),
    }
    const progress = createProgress()
    progress.agmAudioSentAt = new Map([['m/own.mp3', 5000]])
    applyMirrorEvents(
        progress,
        [
            { type: 'state_changed', atMs: 10, from: 'reset', to: 'intro' },
            { type: 'human_audioclue', atMs: 20, path: 'm/h.mp3', text: 'm/h.mp3', t: 15 },
            { type: 'agm_audioclue', atMs: 30, path: 'm/own.mp3', text: 'm/own.mp3', t: 5100 },
            { type: 'agm_audioclue', atMs: 40, path: 'm/other.mp3', text: 'm/other.mp3', t: 40 },
        ],
        { instance: 2, audioContext }
    )
    assert.deepEqual(calls, [
        ['state', 2, 'reset', 'intro', 10],
        ['intro', 2, 10],
        ['clue', 2, 'm/h.mp3', 15, 'human'],
        ['clue', 2, 'm/other.mp3', 40, 'agm'],
    ])
    assert.equal(progress.lastClueAtMs, 40)
    assert.ok(progress.sentAudio.has('m/h.mp3'))
})

test('help request without player speech is ignored, and rows carry audio_exclusion', async () => {
    const s = setup({ assess: () => ({ completed: [], askedForHelp: true, rationale: 'help' }) })
    s.ctx.audioExclusion = true
    s.ctx.transcriptBuffer = { playerSpeech: () => [] }
    const out = await evaluate(s.ctx, s.deps)
    assert.equal(out.outcome, 'no_clue_due')
    assert.equal(s.sent.length, 0)
    assert.ok(rows(s.db).every((r) => r.audio_exclusion === 1))
})

test('router hooks: onTick runs every evaluation, a voice clue records request_source, a stall clue leaves it null', async () => {
    const ticks = []
    const by = []
    const router = { onTick: (i, n) => ticks.push([i, n]), onClueSent: (i, b) => by.push([i, b]) }
    const s = setup({ assess: () => ({ completed: [], askedForHelp: true, rationale: 'help' }) })
    s.deps.router = router
    s.ctx.transcriptBuffer = { playerSpeech: () => [{ text: 'give us a hint', startMs: 999_000, endMs: 1_000_000 }] }
    s.ctx.progress.lastClueAtMs = null
    await evaluate(s.ctx, s.deps)
    assert.equal(ticks.length, 1)
    assert.deepEqual(by, [[0, 'agm']])
    assert.equal(rows(s.db).find((x) => x.kind === 'action' && x.action === 'clue').request_source, 'voice')

    const t = setup()
    t.deps.router = router
    t.advance(121_000)
    await evaluate(t.ctx, t.deps)
    assert.equal(ticks.length, 2)
    assert.equal(rows(t.db).find((x) => x.kind === 'action').request_source, null)
})

test('router hooks: onTick runs on gated exits and a throwing hook does not stop the engine', async () => {
    const s = setup({ viewState: 'reset' })
    let n = 0
    s.deps.router = { onTick: () => (n++, Promise.reject(new Error('x'))), onClueSent: () => {} }
    const out = await evaluate(s.ctx, s.deps)
    assert.equal(n, 1)
    assert.equal(out.outcome, 'not_running')
})

test('router hooks: human clues call onClueSent with gm', () => {
    const by = []
    const router = { onClueSent: (i, b) => by.push([i, b]) }
    applyMirrorEvents(createProgress(), [
        { type: 'human_clue', text: 't', atMs: 1 },
        { type: 'human_audioclue', path: 'a.mp3', atMs: 2 },
        { type: 'agm_audioclue', path: 'b.mp3', atMs: 3 },
    ], { instance: 4, router })
    assert.deepEqual(by, [[4, 'gm'], [4, 'gm']])
})
