import test from 'node:test'
import assert from 'node:assert/strict'
import { createGestureRouter } from '../src/gesture/gestureRouter.js'
import {
    jpegSize,
    createNormalisedPersonBoxes,
} from '../src/gesture/poseFrames.js'
import { createEngineState } from '../src/decisionEngine.js'
import { createProgress } from '../src/progress.js'

const library = {
    clues: { Lock: ['look at the lock', 'try 1234'] },
    audioclues: {},
}
const cfg = {
    enabled: true,
    puzzles: {
        lock: {
            stages: [
                { category: 'Lock', text: 'look at the lock' },
                { category: 'Lock', text: 'try 1234' },
            ],
        },
    },
}
const gesture = {
    enabled: true,
    frameRate: 3,
    holdSec: 0.5,
    windowSec: 4,
    minVisiblePeople: 1,
    majorityFraction: 0.5,
    cooldownSec: 20,
    minGapSec: 10,
    deferralExpirySec: 30,
}

function setup({ lastClueAtMs = null, paused = false } = {}) {
    const rows = []
    const sent = []
    let nowMs = 100_000
    const progress = createProgress()
    progress.lastClueAtMs = lastClueAtMs
    const ctx = {
        cfg,
        config: { minClueGapSec: 60, gesture },
        view: { state: 'running', paused },
        progress,
        library,
        synced: true,
        engineState: createEngineState(),
        sender: {
            sendClue: (i, t) => (sent.push([i, t]), true),
            sendAudioClue: () => true,
        },
        instance: 0,
        sessionId: 'sess',
    }
    const router = createGestureRouter({
        getContext: () => ctx,
        write: (_i, entry) => (rows.push(entry), true),
        clock: () => nowMs,
        newId: () => 'req-1',
    })
    const hold = async () => {
        await router.onSample(0, { detected: 2, atHead: 2, arrivedMs: 0 })
        await router.onSample(0, { detected: 2, atHead: 2, arrivedMs: 600 })
    }
    return { router, rows, sent, ctx, hold, setNow: (v) => (nowMs = v) }
}

test('a held gesture sends the next library clue and logs the request', async () => {
    const { hold, rows, sent } = setup()
    await hold()
    assert.deepEqual(sent, [[0, 'look at the lock']])
    assert.deepEqual(
        rows.map((r) => r.kind),
        ['action', 'gesture_request']
    )
    assert.equal(rows[1].outcome, 'sent')
    assert.equal(rows[1].requestId, 'req-1')
})

test('inside the gap the request is deferred, then sent on a later tick', async () => {
    const { router, hold, rows, sent, setNow } = setup({ lastClueAtMs: 95_000 })
    await hold()
    assert.equal(sent.length, 0)
    assert.equal(rows.at(-1).outcome, 'deferred')
    setNow(106_000)
    await router.onTick(0, 106_000)
    assert.equal(sent.length, 1)
    assert.equal(rows.at(-1).outcome, 'deferred_sent')
})

test('a gm clue answers the deferred request and nothing is sent', async () => {
    const { router, hold, rows, sent, setNow } = setup({ lastClueAtMs: 95_000 })
    await hold()
    await router.onClueSent(0, 'gm')
    assert.equal(rows.at(-1).outcome, 'answered_by_gm')
    setNow(120_000)
    await router.onTick(0, 120_000)
    assert.equal(sent.length, 0)
})

test('a paused instance logs the request and sends nothing', async () => {
    const { hold, rows, sent } = setup({ paused: true })
    await hold()
    assert.equal(sent.length, 0)
    assert.equal(rows.at(-1).outcome, 'paused')
})

test('jpegSize reads the frame size and person boxes are normalised', async () => {
    const jpeg = Buffer.from([
        0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9,
    ])
    assert.deepEqual(jpegSize(jpeg), { width: 640, height: 480 })
    assert.equal(jpegSize(Buffer.from([1, 2, 3, 4])), null)
    const boxes = createNormalisedPersonBoxes(() => ({
        personBoxes: async () => [{ x: 320, y: 240, w: 64, h: 48 }],
    }))
    assert.deepEqual(await boxes(jpeg), [{ x: 0.5, y: 0.5, w: 0.1, h: 0.1 }])
    assert.equal(await createNormalisedPersonBoxes(() => null)(jpeg), null)
})
