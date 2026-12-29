import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { createLatestFrameHolder } from '../src/latestFrameHolder.js'

test('keeps one frame per instance and overwrites it', () => {
    const h = createLatestFrameHolder()
    h.set(0, { bytes: Buffer.from('a') })
    h.set(0, { bytes: Buffer.from('b') })
    h.set(1, { bytes: Buffer.from('c') })
    assert.equal(h.get(0).bytes.toString(), 'b')
    assert.equal(h.get(1).bytes.toString(), 'c')
    assert.equal(h.get(2), null)
})

test('no server without a port', async () => {
    const h = createLatestFrameHolder()
    assert.equal(await h.start(), false)
    assert.equal(h.port(), null)
})

test('serves the latest frame on loopback only', async () => {
    const h = createLatestFrameHolder({ port: 0 })
    assert.equal(await h.start(), true)
    h.set(0, { bytes: Buffer.from('jpegbytes') })
    const res = await fetch(`http://127.0.0.1:${h.port()}/frame/0`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'jpegbytes')
    assert.equal((await fetch(`http://127.0.0.1:${h.port()}/frame/1`)).status, 404)
    assert.equal((await fetch(`http://127.0.0.1:${h.port()}/other`)).status, 404)
    await h.close()
})

test('bind failure is logged and holder stays in memory', async () => {
    const blocker = net.createServer()
    await new Promise((r) => blocker.listen(0, '127.0.0.1', r))
    const logs = []
    const h = createLatestFrameHolder({
        port: blocker.address().port,
        log: (m) => logs.push(m),
    })
    assert.equal(await h.start(), false)
    assert.equal(logs.length, 1)
    h.set(0, { bytes: Buffer.from('x') })
    assert.equal(h.get(0).bytes.toString(), 'x')
    blocker.close()
})
