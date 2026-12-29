import test from 'node:test'
import assert from 'node:assert/strict'
import { sendGestureClue } from '../src/gesture/hintRouter.js'
import { createEngineState } from '../src/decisionEngine.js'
import { createProgress, commitClue } from '../src/progress.js'

const ID = '123e4567-e89b-42d3-a456-426614174000'
const library = { clues: { Lock: ['look at the lock', 'try 1234'], General: ['think'] }, audioclues: {} }
const cfg = { enabled: true, puzzles: { lock: { stages: [{ category: 'Lock', text: 'look at the lock' }, { category: 'Lock', text: 'try 1234' }] } } }

function setup(over = {}) {
    const rows = []
    const sent = []
    return {
        rows,
        sent,
        args: {
            engineState: createEngineState(),
            view: { state: 'running', paused: false },
            cfg,
            config: { gesture: { minGapSec: 10 } },
            synced: true,
            progress: createProgress(),
            library,
            ev: { requestId: ID, detected: 2, atHead: 1 },
            sender: { sendClue: (i, t) => (sent.push([i, t]), true), sendAudioClue: () => true },
            write: (r) => (rows.push(r), true),
            now: () => 100000,
            instance: 'a',
            sessionId: 's',
            ...over,
        },
    }
}

test('commitClue updates all four fields', () => {
    const p = createProgress()
    commitClue(p, { kind: 'audioclue', text: 't', audioPath: 'x.mp3', puzzle: 'lock', stage: 1, category: 'Lock' }, 5)
    assert.equal(p.lastClueAtMs, 5)
    assert.ok(p.sentTexts.has('t') && p.sentAudio.has('x.mp3'))
    assert.equal(p.stageSent.lock, 2)
})

test('sends the next clue and logs action then gesture_request with the same id', async () => {
    const { args, rows, sent } = setup()
    const r = await sendGestureClue(args)
    assert.deepEqual(r, { outcome: 'sent', sent: true })
    assert.deepEqual(sent, [['a', 'look at the lock']])
    assert.deepEqual(rows.map((x) => x.kind), ['action', 'gesture_request'])
    assert.equal(rows[0].requestSource, 'gesture')
    assert.equal(rows[0].requestId, ID)
    assert.equal(rows[1].requestId, ID)
    assert.equal(args.progress.lastClueAtMs, 100000)
})

test('paused gate sends nothing', async () => {
    const { args, rows, sent } = setup({ view: { state: 'running', paused: true } })
    assert.equal((await sendGestureClue(args)).outcome, 'paused')
    assert.equal(sent.length, 0)
    assert.equal(rows.length, 1)
})

test('no unsent clue gives no_clue_available', async () => {
    const { args, sent } = setup()
    for (const t of ['look at the lock', 'try 1234', 'think']) args.progress.sentTexts.add(t)
    assert.equal((await sendGestureClue(args)).outcome, 'no_clue_available')
    assert.equal(sent.length, 0)
})

test('unwritable action row means nothing is sent', async () => {
    const { args, sent } = setup({ write: () => false })
    assert.equal((await sendGestureClue(args)).sent, false)
    assert.equal(sent.length, 0)
})
