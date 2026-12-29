import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createJpegSplitter, buildGestureFfmpegArgs, createGestureFrameSource } from '../src/gesture/frameSource.js'

const jpeg = (n) => Buffer.from([0xff, 0xd8, n, n, 0xff, 0xd9])

test('args use tcp, -an, fps and scale filters, mjpeg pipe', () => {
    const a = buildGestureFfmpegArgs('rtsp://c/x', { frameRate: 3, frameWidth: 640 })
    assert.deepEqual(a.slice(0, 4), ['-rtsp_transport', 'tcp', '-i', 'rtsp://c/x'])
    assert.ok(a.includes('-an'))
    assert.equal(a[a.indexOf('-vf') + 1], 'fps=3,scale=640:-2')
    assert.deepEqual(a.slice(-5), ['-f', 'image2pipe', '-vcodec', 'mjpeg', '-'])
})

test('splitter handles frames split across chunks and junk between', () => {
    const s = createJpegSplitter()
    const all = Buffer.concat([Buffer.from([1, 2]), jpeg(1), jpeg(2), jpeg(3)])
    const out = []
    for (let i = 0; i < all.length; i += 5) out.push(...s.push(all.subarray(i, i + 5)))
    assert.deepEqual(out, [jpeg(1), jpeg(2), jpeg(3)])
})

function fakeSpawn() {
    const procs = []
    const fn = (cmd, args) => {
        const p = new EventEmitter()
        p.stdout = new EventEmitter()
        p.kill = () => {
            p.killed = true
        }
        p.cmd = cmd
        p.args = args
        procs.push(p)
        return p
    }
    return { fn, procs }
}

test('busy consumer: waiting frame is replaced by the newest', async () => {
    const { fn, procs } = fakeSpawn()
    const seen = []
    let release
    let t = 0
    const src = createGestureFrameSource({
        rtspUrl: 'rtsp://c/x',
        frameRate: 2,
        frameWidth: 320,
        spawnFn: fn,
        monotonic: () => ++t,
        onFrame: (f) => {
            seen.push(f)
            return new Promise((r) => (release = r))
        },
    })
    src.start()
    procs[0].stdout.emit('data', Buffer.concat([jpeg(1), jpeg(2), jpeg(3)]))
    assert.equal(seen.length, 1)
    assert.deepEqual(seen[0].jpeg, jpeg(1))
    assert.equal(src.droppedCount(), 1)
    release()
    await new Promise((r) => setImmediate(r))
    assert.equal(seen.length, 2)
    assert.deepEqual(seen[1].jpeg, jpeg(3))
    assert.ok(seen[1].arrivedMs > seen[0].arrivedMs)
    release()
    src.stop()
    assert.equal(procs[0].killed, true)
})

test('restarts ffmpeg after exit while running, not after stop', () => {
    const { fn, procs } = fakeSpawn()
    const timers = []
    const src = createGestureFrameSource({
        rtspUrl: 'rtsp://c/x',
        frameRate: 2,
        frameWidth: 320,
        spawnFn: fn,
        onFrame() {},
        setTimer: (f) => timers.push(f) && f,
        clearTimer() {},
    })
    src.start()
    procs[0].emit('close', 1)
    assert.equal(timers.length, 1)
    timers[0]()
    assert.equal(procs.length, 2)
    src.stop()
    procs[1].emit('close', 0)
    assert.equal(timers.length, 1)
})
