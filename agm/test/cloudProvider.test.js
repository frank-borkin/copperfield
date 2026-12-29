import test from 'node:test'
import assert from 'node:assert/strict'
import { createCloudOpenAiCompatible } from '../src/providers/model/cloud-openai-compatible.js'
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

const reply = (content, status = 200) => async () =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        status,
    })

const make = (fetch, extra = {}) =>
    createCloudOpenAiCompatible(
        { model: 'm', ...extra },
        { fetch, env: { CLOUD_MODEL_API_KEY: 'sekret' } }
    )

test('registered as remote', () => {
    assert.equal(providerLocality('model', 'cloud-openai-compatible'), 'remote')
})

test('sends https chat completion with image and text parts', async () => {
    let seen
    const p = make(async (url, init) => {
        seen = { url: String(url), init }
        return reply('{"completed":["a"],"askedForHelp":false,"rationale":"r"}')()
    })
    const out = await p.assess(request)
    assert.deepEqual(out, { completed: ['a'], askedForHelp: false, rationale: 'r' })
    assert.equal(seen.url, 'https://api.openai.com/v1/chat/completions')
    assert.equal(seen.init.headers.authorization, 'Bearer sekret')
    const body = JSON.parse(seen.init.body)
    const types = body.messages[1].content.map((c) => c.type)
    assert.deepEqual(types, ['text', 'image_url'])
})

test('drops completed items that are not tick items', async () => {
    const p = make(
        reply('{"completed":["a","zzz"],"askedForHelp":true,"rationale":""}')
    )
    assert.deepEqual((await p.assess(request)).completed, ['a'])
})

test('malformed output and bad status are failures', async () => {
    for (const content of [
        'nope',
        '{"completed":"a","askedForHelp":false,"rationale":""}',
        '{"completed":[],"askedForHelp":"no","rationale":""}',
        '{"completed":[],"askedForHelp":false}',
    ]) {
        await assert.rejects(make(reply(content)).assess(request))
    }
    await assert.rejects(make(reply('{}', 500)).assess(request), /HTTP 500/)
})

test('timeout aborts the request', async () => {
    const p = make(
        (url, { signal }) =>
            new Promise((_, reject) =>
                signal.addEventListener('abort', () => reject(new Error('x')))
            ),
        { timeoutMs: 20 }
    )
    await assert.rejects(p.assess(request), /timed out/)
})

test('refuses non-https endpoint and missing key', () => {
    assert.throws(() => make(reply(''), { endpoint: 'http://x/v1' }), /https/)
    assert.throws(
        () => createCloudOpenAiCompatible({ model: 'm' }, { env: {} }),
        /CLOUD_MODEL_API_KEY/
    )
})
