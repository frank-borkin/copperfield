import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalOpenAiCompatible } from '../src/providers/model/local-openai-compatible.js'
import { providerLocality } from '../src/providers/index.js'

const request = {
    instance: 0,
    gameName: 'Game',
    tickItems: ['a', 'b'],
    frames: [{ id: 'f1', mime: 'image/jpeg', bytes: Buffer.from('x') }],
    transcript: [{ text: 'hello', tMs: 1 }],
    tickState: { a: false, b: false },
    visionEnabled: true,
}

const ok = (content) => ({
    status: 200,
    bodyText: JSON.stringify({ choices: [{ message: { content } }] }),
})
const GOOD = '{"completed":["a"],"askedForHelp":false,"rationale":"r"}'

const make = (post, extra = {}) =>
    createLocalOpenAiCompatible(
        { endpoint: 'http://127.0.0.1:8080/v1/', model: 'm', ...extra },
        { transport: { post }, env: {} }
    )

test('registered as local', () => {
    assert.equal(providerLocality('model', 'local-openai-compatible'), 'local')
})

test('posts chat completion with image part in vision mode', async () => {
    let seen
    const p = make(async (url, body, opts) => {
        seen = { url, body, opts }
        return ok(GOOD)
    })
    const out = await p.assess(request)
    assert.deepEqual(out, { completed: ['a'], askedForHelp: false, rationale: 'r' })
    assert.equal(seen.url, 'http://127.0.0.1:8080/v1/chat/completions')
    assert.equal(seen.body.temperature, 0)
    assert.equal(seen.body.stream, false)
    assert.equal(seen.body.model, 'm')
    assert.equal(seen.opts.headers.authorization, undefined)
    const parts = seen.body.messages[1].content
    assert.deepEqual(parts.map((c) => c.type), ['text', 'image_url'])
    assert.ok(parts[1].image_url.url.startsWith('data:image/jpeg;base64,'))
})

test('text-only request carries no image parts', async () => {
    let body
    const p = make(async (_u, b) => {
        body = b
        return ok(GOOD)
    })
    await p.assess({ ...request, visionEnabled: false, frames: [] })
    assert.deepEqual(body.messages[1].content.map((c) => c.type), ['text'])
})

test('sends bearer key when configured', async () => {
    let headers
    const p = make(
        async (_u, _b, o) => {
            headers = o.headers
            return ok(GOOD)
        },
        { apiKey: 'k' }
    )
    await p.assess(request)
    assert.equal(headers.authorization, 'Bearer k')
})

test('malformed output, bad status and timeout are failures', async () => {
    await assert.rejects(make(async () => ok('not json')).assess(request))
    await assert.rejects(make(async () => ({ status: 500, bodyText: '' })).assess(request), /HTTP 500/)
    const slow = make(
        (_u, _b, { signal }) =>
            new Promise((_res, rej) => signal.addEventListener('abort', () => rej(new Error('x')))),
        { timeoutMs: 20 }
    )
    await assert.rejects(slow.assess(request), /timed out/)
})
