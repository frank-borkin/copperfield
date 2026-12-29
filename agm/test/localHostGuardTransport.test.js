import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createGuardedTransport, BlockedRequestError } from '../src/localHostGuard.js'

function serve(handler) {
    return new Promise((resolve) => {
        const s = http.createServer(handler)
        s.listen(0, '127.0.0.1', () => resolve(s))
    })
}
const body = (req) =>
    new Promise((r) => {
        let d = ''
        req.on('data', (c) => (d += c))
        req.on('end', () => r(d))
    })

test('posts JSON to an allowlisted loopback literal', async () => {
    const s = await serve(async (req, res) => {
        res.end(await body(req))
    })
    const t = createGuardedTransport({ allowlist: ['127.0.0.1'] })
    const r = await t.post(`http://127.0.0.1:${s.address().port}/x`, { a: 1 })
    s.close()
    assert.equal(r.status, 200)
    assert.deepEqual(JSON.parse(r.bodyText), { a: 1 })
})

test('rejects bad urls, credentials, non-allowlisted and non-local literals', async () => {
    const t = createGuardedTransport({ allowlist: ['127.0.0.1', '8.8.8.8'] })
    const cause = async (u) => {
        try {
            await t.post(u, {})
        } catch (e) {
            assert.ok(e instanceof BlockedRequestError)
            return e.cause
        }
    }
    assert.equal(await cause('ftp://127.0.0.1/'), 'bad_url')
    assert.equal(await cause('nonsense'), 'bad_url')
    assert.equal(await cause('http://u:p@127.0.0.1/'), 'bad_url')
    assert.equal(await cause('http://10.0.0.1/'), 'not_allowlisted')
    assert.equal(await cause('http://8.8.8.8/'), 'non_local_address')
})

test('hostname resolving to a non-local address is blocked, local one connects (single and all forms)', async () => {
    const s = await serve((req, res) => res.end('ok'))
    const port = s.address().port
    const bad = createGuardedTransport({
        allowlist: ['svc.lan'],
        lookup: (h, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }, { address: '8.8.8.8', family: 4 }]),
    })
    await assert.rejects(bad.post(`http://svc.lan:${port}/`, {}), (e) => e.cause === 'non_local_address')
    const good = createGuardedTransport({
        allowlist: ['svc.lan'],
        lookup: (h, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]),
    })
    assert.equal((await good.post(`http://svc.lan:${port}/`, {})).bodyText, 'ok')
    s.close()
})

test('redirects are not followed and report the Location host', async () => {
    const s = await serve((req, res) => {
        res.writeHead(302, { location: 'http://evil.example/x' })
        res.end()
    })
    const t = createGuardedTransport({ allowlist: ['127.0.0.1'] })
    await assert.rejects(
        t.post(`http://127.0.0.1:${s.address().port}/`, {}),
        (e) => e.cause === 'redirect' && e.host === 'evil.example'
    )
    s.close()
})
