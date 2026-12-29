import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldRun, createGestureController } from '../src/gesture/gestureController.js'

const base = {
    switchOn: true,
    instanceEnabled: true,
    refused: false,
    hasCameraUrl: true,
    serverState: 'running',
    cameraAvailable: true,
}

test('shouldRun is true only when every input allows it', () => {
    assert.equal(shouldRun(base), true)
    for (const [k, v] of Object.entries({
        switchOn: false,
        instanceEnabled: false,
        refused: true,
        hasCameraUrl: false,
        serverState: 'paused',
        cameraAvailable: false,
    })) {
        assert.equal(shouldRun({ ...base, [k]: v }), false, k)
    }
})

function harness({ withSampler = true, url = 'rtsp://x', loadFails = false } = {}) {
    let now = 0
    const timers = []
    const rows = []
    const healthFns = new Set()
    let health = 'ok'
    const sources = []
    const workers = []
    const cfg = {
        switchOn: true,
        instanceEnabled: true,
        refused: false,
        rtspUrl: url,
        gesture: { frameRate: 3, frameWidth: 640, sourceTimeoutSec: 30 },
    }
    const sampler = withSampler
        ? { health: () => health, onHealth: (fn) => (healthFns.add(fn), () => healthFns.delete(fn)) }
        : null
    const c = createGestureController({
        instances: [0],
        getConfig: () => cfg,
        sampler,
        createWorker: () => {
            const w = {
                closed: false,
                load: async () => {
                    if (loadFails) throw new Error('no model')
                },
                countGesture: async () => ({ detected: 3, atHead: 2 }),
                close: async () => {
                    w.closed = true
                },
            }
            workers.push(w)
            return w
        },
        createSource: (i, _c, onFrame) => {
            const s = { running: false, onFrame, start: () => (s.running = true), stop: () => (s.running = false) }
            sources.push(s)
            return s
        },
        log: (i, cat) => rows.push(cat),
        clock: () => now,
        setTimer: (fn, ms) => {
            const t = { fn, at: now + ms, live: true }
            timers.push(t)
            return t
        },
        clearTimer: (t) => {
            t.live = false
        },
        logger: { error() {} },
    })
    const advance = (ms) => {
        now += ms
        for (const t of timers.filter((x) => x.live && x.at <= now)) {
            t.live = false
            t.fn()
        }
    }
    const settle = () => new Promise((r) => setImmediate(r))
    return {
        c, rows, sources, workers, cfg, advance, settle,
        setHealth(h) {
            health = h
            for (const fn of healthFns) fn(0, h)
        },
    }
}

test('starts on running, stops when the state leaves running, logs started once', async () => {
    const h = harness()
    h.c.setState(0, 'reset')
    assert.equal(h.sources.length, 0)
    h.c.setState(0, 'running')
    await h.settle()
    assert.deepEqual(h.rows, ['started'])
    assert.equal(h.c.isRunning(0), true)
    h.c.setState(0, 'paused')
    assert.equal(h.c.isRunning(0), false)
    assert.equal(h.sources[0].running, false)
    assert.deepEqual(h.rows, ['started'])
})

test('switch off starts nothing; no camera url logs once per run', async () => {
    const off = harness()
    off.cfg.switchOn = false
    off.c.setState(0, 'running')
    await off.settle()
    assert.equal(off.sources.length, 0)
    assert.deepEqual(off.rows, [])

    const none = harness({ url: null })
    none.c.setState(0, 'running')
    none.c.reload()
    none.c.reload()
    await none.settle()
    assert.deepEqual(none.rows, ['no_camera_url'])
    assert.equal(none.sources.length, 0)
})

test('sampler camera alert stops the pipeline and recovery logs restarted on first frame', async () => {
    const h = harness()
    h.c.setState(0, 'running')
    await h.settle()
    h.setHealth('camera_unavailable')
    assert.equal(h.c.isRunning(0), false)
    assert.deepEqual(h.rows, ['started', 'camera_lost'])
    h.setHealth('ok')
    await h.settle()
    assert.equal(h.c.isRunning(0), true)
    assert.deepEqual(h.rows, ['started', 'camera_lost'])
    await h.sources[1].onFrame({ jpeg: Buffer.alloc(1), arrivedMs: 1 })
    assert.deepEqual(h.rows, ['started', 'camera_lost', 'restarted'])
})

test('without a sampler, sourceTimeoutSec without a frame is camera loss; retry every 10 s', async () => {
    const h = harness({ withSampler: false })
    h.c.setState(0, 'running')
    await h.settle()
    h.advance(30_000)
    assert.equal(h.c.isRunning(0), false)
    assert.deepEqual(h.rows, ['started', 'camera_lost'])
    h.advance(10_000)
    await h.settle()
    assert.equal(h.c.isRunning(0), true)
    await h.sources[1].onFrame({ jpeg: Buffer.alloc(1), arrivedMs: 1 })
    assert.deepEqual(h.rows, ['started', 'camera_lost', 'restarted'])
})

test('pose load failure logs once, starts no pipeline and keeps retrying', async () => {
    const h = harness({ loadFails: true })
    h.c.setState(0, 'running')
    await h.settle()
    h.advance(10_000)
    await h.settle()
    assert.deepEqual(h.rows, ['pose_load_failed'])
    assert.equal(h.sources.length, 0)
    assert.equal(h.workers.length, 2)
    h.c.stop()
})
