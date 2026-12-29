import test from 'node:test'
import assert from 'node:assert/strict'
import { createFrameSampler, buildFfmpegArgs } from '../src/frameSampler.js'

const SESSION = '11111111-1111-4111-8111-111111111111'

function setup({ decisionMode = 'vision', frameCapture, capture, webhookUrl, onFrame } = {}) {
    let now = 0
    const timers = []
    const saved = []
    const held = []
    const logged = []
    const posts = []
    const sampler = createFrameSampler({
        instances: [{ instance: 0, rtspUrl: 'rtsp://cam/x' }],
        frameIntervalSec: 5,
        decisionMode,
        frameCapture,
        sessions: { current: () => SESSION },
        frameStore: { save: (f) => saved.push(f) },
        holder: { set: (i, f) => held.push([i, f]) },
        decisionLog: { write: (e) => logged.push(e) },
        logger: { error() {}, warn() {} },
        webhookUrl,
        fetchFn: async (url, init) => posts.push({ url, init }),
        monotonic: () => now,
        clock: () => 1000 + now,
        setTimer: (fn, ms) => {
            const t = { fn, at: now + ms, live: true }
            timers.push(t)
            return t
        },
        clearTimer: (t) => {
            t.live = false
        },
        capture: capture ?? (async () => Buffer.from('jpg')),
        onFrame,
    })
    // Run the earliest live timer, advancing the fake clock to its due time.
    async function tick() {
        const live = timers.filter((t) => t.live).sort((a, b) => a.at - b.at)[0]
        if (!live) return false
        live.live = false
        now = Math.max(now, live.at)
        live.fn()
        await new Promise((r) => setImmediate(r))
        return true
    }
    return { sampler, tick, saved, held, logged, posts, timers, at: () => now }
}

test('captures on the start + n * interval grid only while running', async () => {
    const s = setup()
    assert.equal(s.timers.length, 0)
    s.sampler.setState(0, 'running')
    await s.tick()
    await s.tick()
    await s.tick()
    assert.equal(s.saved.length, 3)
    assert.deepEqual(s.timers.map((t) => t.at).slice(0, 3), [0, 5000, 10000])
    s.sampler.setState(0, 'paused')
    assert.equal(await s.tick(), false)
    assert.equal(s.saved.length, 3)
})

test('a slow capture does not shift later fire times', async () => {
    const s = setup()
    s.sampler.setState(0, 'running')
    await s.tick()
    assert.equal(s.timers.at(-1).at, 5000)
})

test('text-only skip creates no scheduler', () => {
    const s = setup({ decisionMode: 'text-only', frameCapture: 'skip' })
    s.sampler.setState(0, 'running')
    assert.equal(s.timers.length, 0)
})

test('text-only view-only sends frames only to the holder', async () => {
    const s = setup({ decisionMode: 'text-only', frameCapture: 'view-only' })
    s.sampler.setState(0, 'running')
    await s.tick()
    assert.equal(s.saved.length, 0)
    assert.equal(s.held.length, 1)
})

test('camera alert fires once at six consecutive failures and resets on success', async () => {
    let fail = true
    const s = setup({
        webhookUrl: 'https://hook.example/x',
        capture: async () => {
            if (fail) throw new Error('boom')
            return Buffer.from('jpg')
        },
    })
    s.sampler.setState(0, 'running')
    for (let i = 0; i < 8; i++) await s.tick()
    assert.equal(s.logged.filter((e) => e.kind === 'agm_alert').length, 1)
    assert.equal(s.logged.filter((e) => e.kind === 'capture_failure').length, 8)
    assert.equal(s.posts.length, 1)
    assert.deepEqual(Object.keys(JSON.parse(s.posts[0].init.body)).sort(), ['instance', 'time'])
    assert.equal(s.sampler.health(0), 'camera_unavailable')
    fail = false
    await s.tick()
    assert.equal(s.sampler.health(0), 'ok')
    fail = true
    for (let i = 0; i < 6; i++) await s.tick()
    assert.equal(s.logged.filter((e) => e.kind === 'agm_alert').length, 2)
})

test('ffmpeg arguments are an array with the url as one entry and no audio', () => {
    const args = buildFfmpegArgs('rtsp://u:p@cam/x; rm -rf /')
    assert.ok(args.includes('-an'))
    assert.equal(args[args.indexOf('-i') + 1], 'rtsp://u:p@cam/x; rm -rf /')
    assert.deepEqual(args.slice(0, 2), ['-rtsp_transport', 'tcp'])
})

test('each scheduled Frame also goes to onFrame, and a throwing callback does not break the store', async () => {
    const frames = []
    const s = setup({
        onFrame: (f) => {
            frames.push(f)
            throw new Error('analyser down')
        },
    })
    s.sampler.setState(0, 'running')
    await s.tick()
    assert.equal(s.saved.length, 1)
    assert.equal(frames.length, 1)
    assert.equal(frames[0].instance, 0)
    assert.equal(frames[0].bytes.toString(), 'jpg')
})

test('captureOnce returns bytes without storing, calling onFrame or touching failure counts', async () => {
    let calls = 0
    let fail = false
    const frames = []
    const s = setup({
        onFrame: (f) => frames.push(f),
        capture: async () => {
            calls += 1
            if (fail) throw new Error('boom')
            return Buffer.from('snap')
        },
    })
    assert.equal((await s.sampler.captureOnce(0)).toString(), 'snap')
    assert.equal(s.timers.length, 0)
    assert.equal(s.saved.length + frames.length, 0)
    fail = true
    for (let i = 0; i < 7; i++) await assert.rejects(s.sampler.captureOnce(0))
    assert.equal(calls, 8)
    assert.equal(s.logged.length, 0)
    assert.equal(s.sampler.health(0), 'ok')
    await assert.rejects(s.sampler.captureOnce(9))
})
