import test from 'node:test'
import assert from 'node:assert/strict'
import { createSocketClient } from '../src/socketClient.js'

function fakeEnv() {
    const handlers = {}
    const emitted = []
    let gmCb = null
    const socket = {
        connected: true,
        on: (ev, fn) => void (handlers[ev] = fn),
        emit: (ev, payload) => {
            if (ev === 'gm') gmCb = payload
            else emitted.push([ev, payload])
        },
        close: () => {},
    }
    let ioArgs
    const ioFactory = (url, opts) => {
        ioArgs = [url, opts]
        return socket
    }
    const pendingTimers = []
    const timers = {
        setTimeout: (fn, ms) => {
            const t = { fn, ms, cleared: false }
            pendingTimers.push(t)
            return t
        },
        clearTimeout: (t) => {
            if (t) t.cleared = true
        },
    }
    const fire = (ms) => pendingTimers.filter((t) => t.ms === ms && !t.cleared).forEach((t) => ((t.cleared = true), t.fn()))
    return { handlers, emitted, ioFactory, timers, fire, getIoArgs: () => ioArgs, replyGm: (r) => gmCb(r) }
}

const games = [{ instances: [{ id: 5 }, { id: 7 }], tickAverages: {} }]
const config = {
    serverUrl: 'http://x',
    instances: [
        { instanceId: 5, enabled: true },
        { instanceId: 7, enabled: false },
    ],
}

test('connects with auth and reconnect options', () => {
    const env = fakeEnv()
    createSocketClient({ config, secret: 's', ioFactory: env.ioFactory, timers: env.timers })
    assert.deepEqual(env.getIoArgs(), [
        'http://x',
        { auth: { role: 'agm', secret: 's' }, reconnection: true, reconnectionDelay: 1000, reconnectionDelayMax: 10000 },
    ])
})

test('refuses sends until a status is applied, then sends with gm AI and array index', () => {
    const env = fakeEnv()
    let synced = 0
    const c = createSocketClient({ config, secret: 's', ioFactory: env.ioFactory, timers: env.timers, onSynced: () => synced++ })
    env.handlers.connect()
    env.replyGm({ status: 'ok', games })
    assert.equal(c.sendClue(0, 'hi'), false)
    env.handlers.status({ instance: 5, state: 'running' })
    assert.equal(synced, 1)
    assert.equal(c.sendClue(0, 'hi'), true)
    assert.equal(c.sendAudioClue(0, 'a.mp3'), true)
    assert.equal(c.sendTick(0, 'lock', true), true)
    assert.deepEqual(env.emitted, [
        ['clue', { instance: 0, clue: 'hi', gm: 'AI' }],
        ['audioclue', { instance: 0, audioclue: 'a.mp3', gm: 'AI' }],
        ['tickitem', { instance: 0, item: 'lock', value: true, gm: 'AI' }],
    ])
})

test('resync_failed after 15 s keeps refusing; reconnect resets to unsynced', () => {
    const env = fakeEnv()
    const logged = []
    const c = createSocketClient({
        config,
        secret: 's',
        ioFactory: env.ioFactory,
        timers: env.timers,
        decisionLog: { write: (e) => logged.push(e) },
    })
    env.handlers.connect()
    env.replyGm({ status: 'ok', games })
    env.fire(15000)
    assert.equal(logged[0].kind, 'resync_failed')
    assert.equal(logged[0].sessionId, null)
    assert.equal(c.sendClue(0, 'x'), false)
    env.handlers.status({ instance: 5 })
    assert.equal(c.isSynced(), true)
    env.handlers.connect()
    assert.equal(c.isSynced(), false)
})

test('logs action_not_applied when the change does not appear within 3 s', () => {
    const env = fakeEnv()
    const logged = []
    const warnings = []
    const c = createSocketClient({
        config,
        secret: 's',
        ioFactory: env.ioFactory,
        timers: env.timers,
        logger: { info() {}, error() {}, warn: (m) => warnings.push(m) },
        decisionLog: { write: (e) => logged.push(e) },
        sessionIdFor: () => '11111111-1111-4111-8111-111111111111',
    })
    env.handlers.connect()
    env.replyGm({ status: 'ok', games })
    env.handlers.status({ instance: 5, tick_items: {} })
    c.sendTick(0, 'lock', true)
    c.sendClue(0, 'ok')
    env.handlers.status({ instance: 5, clue: 'ok', tick_items: {} })
    env.fire(3000)
    assert.deepEqual(warnings, ['action_not_applied'])
    assert.equal(logged.length, 1)
    assert.equal(logged[0].kind, 'action_not_applied')
    assert.equal(logged[0].item, 'lock')
})

test('logs connect_error unauthorized at error level', () => {
    const env = fakeEnv()
    const errors = []
    createSocketClient({
        config,
        secret: 's',
        ioFactory: env.ioFactory,
        timers: env.timers,
        logger: { info() {}, warn() {}, error: (m) => errors.push(m) },
    })
    env.handlers.connect_error(new Error('unauthorized'))
    assert.deepEqual(errors, ['connect_error: unauthorized'])
})
