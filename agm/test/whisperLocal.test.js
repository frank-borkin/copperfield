import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createWhisperLocalTranscriber, parseWhisperLine } from '../src/providers/transcriber/whisper-local.js'
import { providerLocality } from '../src/providers/index.js'

function fakeSpawn() {
    const calls = []
    const spawn = (cmd, args, opts) => {
        const proc = new EventEmitter()
        proc.stdout = new EventEmitter()
        proc.killed = false
        proc.kill = () => {
            proc.killed = true
        }
        calls.push({ cmd, args, opts, proc })
        return proc
    }
    return { spawn, calls }
}

const cfg = { instanceId: 3, audioUrl: 'rtsp://x/audio' }

test('registered as a local transcriber', () => {
    assert.equal(providerLocality('transcriber', 'whisper-local'), 'local')
})

test('parses whisper.cpp lines and skips blanks', () => {
    assert.deepEqual(parseWhisperLine('[00:00:01.500 --> 00:00:03.000]   hello there'), {
        startOffsetMs: 1500,
        endOffsetMs: 3000,
        text: 'hello there',
    })
    assert.equal(parseWhisperLine('[00:00:01.500 --> 00:00:03.000]  [BLANK_AUDIO]'), null)
    assert.equal(parseWhisperLine('not a segment'), null)
})

test('runs only while the timer runs, spawns with an argument array and no shell', async () => {
    const { spawn, calls } = fakeSpawn()
    const t = createWhisperLocalTranscriber({ model: 'base.en' }, { spawn, now: () => 1000 })
    await t.start(cfg, () => {})
    assert.equal(calls.length, 0)
    t.setRunning(true)
    assert.equal(calls.length, 1)
    assert.ok(Array.isArray(calls[0].args))
    assert.ok(!calls[0].opts.shell)
    assert.deepEqual(calls[0].args, ['-m', 'base.en', '-f', 'rtsp://x/audio'])
    t.setRunning(false)
    assert.equal(calls[0].proc.killed, true)
})

test('tags segments with instance and timestamp', async () => {
    const { spawn, calls } = fakeSpawn()
    const got = []
    const t = createWhisperLocalTranscriber({}, { spawn, now: () => 10000 })
    await t.start(cfg, (s) => got.push(s))
    t.setRunning(true)
    calls[0].proc.stdout.emit('data', Buffer.from('[00:00:01.000 --> 00:00:02.000] hi\n[00:00:02'))
    calls[0].proc.stdout.emit('data', Buffer.from('.000 --> 00:00:03.000] again\n'))
    assert.equal(got.length, 2)
    assert.equal(got[0].instance, 3)
    assert.equal(got[0].startMs, 11000)
    assert.equal(got[1].text, 'again')
})

test('logs failures without text and restarts with backoff', async () => {
    const { spawn, calls } = fakeSpawn()
    const logs = []
    const timers = []
    const t = createWhisperLocalTranscriber(
        { backoffMs: 100 },
        {
            spawn,
            log: { write: (e) => logs.push(e) },
            setTimeout: (fn, ms) => (timers.push({ fn, ms }), timers.length),
            clearTimeout: () => {},
        }
    )
    await t.start(cfg, () => {})
    t.setRunning(true)
    calls[0].proc.emit('exit', 1, null)
    assert.equal(logs[0].kind, 'transcriber_failure')
    assert.equal(timers[0].ms, 100)
    timers[0].fn()
    assert.equal(calls.length, 2)
    calls[1].proc.emit('exit', 1, null)
    assert.equal(timers[1].ms, 200)
    await t.stop()
    assert.equal(t.running, false)
})
