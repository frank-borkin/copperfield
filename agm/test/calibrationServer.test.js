import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { createOperators, hashToken, verifyToken } from '../src/calibration/operators.js'
import { createCalibrationServer, regionOverlapShare, LOGIN_LIMIT } from '../src/calibration/server.js'
import { createCalibrationStore } from '../src/calibration/store.js'

const JPEG = Buffer.from('fake-jpeg-bytes')
async function setup(extra = {}) {
    const rec = { name: 'sam', ...(await hashToken('s3cret-token')) }
    const dir = mkdtempSync(join(tmpdir(), 'ct-'))
    const rows = []
    const drift = []
    const store = createCalibrationStore({ dir })
    const srv = createCalibrationServer({
        config: { allowedHosts: ['localhost', '127.0.0.1'] },
        operators: createOperators([rec]),
        store,
        sampler: { captureOnce: async () => JPEG },
        getInstanceInfo: (i) => (i === 0 ? { game: 'g', cameraId: 'default', tickItems: { t: false } } : null),
        personBoxes: async () => [],
        extract: async () => Buffer.from('crop'),
        driftMonitor: { recalibrated: (i) => drift.push(['recal', i]), override: (i, op) => drift.push(['override', i, op]) },
        decisionLog: { write: (r) => rows.push(r) },
        logger: { warn() {}, error() {} },
        ...extra,
    })
    return { srv, rows, drift, dir, store }
}
function call(srv, { method = 'GET', url = '/', peer = '127.0.0.1', host = 'localhost', headers = {}, body } = {}) {
    return new Promise((resolve) => {
        const req = new EventEmitter()
        req.method = method
        req.url = url
        req.socket = { remoteAddress: peer }
        req.headers = { host, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }
        req.destroy = () => {}
        const res = {
            headersSent: false,
            writeHead(status, h) {
                this.status = status
                this.headers = h
            },
            end(data) {
                resolve({ status: this.status, headers: this.headers, body: data ? Buffer.from(data) : Buffer.alloc(0) })
            },
        }
        srv.handler(req, res)
        if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
        req.emit('end')
    })
}
const json = (r) => JSON.parse(r.body.toString())
async function login(srv, token = 's3cret-token') {
    const r = await call(srv, { method: 'POST', url: '/api/login', body: { name: 'sam', token } })
    if (r.status !== 200) return { r }
    const cookie = r.headers['set-cookie'].split(';')[0]
    return { r, headers: { cookie, 'x-csrf-token': json(r).csrfToken } }
}
const calibration = () => ({
    schema: 1,
    frame: { width: 1920, height: 1080 },
    regions: [
        { id: 'r1', name: 'A', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, tickItem: 't', states: [{ name: 's', reference: { image: 'r1/s.jpg' } }] },
    ],
})

test('operators: scrypt hash verifies, wrong token and malformed records fail', async () => {
    const rec = await hashToken('abc')
    assert.notEqual(rec.scryptHash, 'abc')
    assert.equal(await verifyToken('abc', rec), true)
    assert.equal(await verifyToken('abd', rec), false)
    assert.equal(await verifyToken('abc', { salt: '', scryptHash: '' }), false)
    const ops = createOperators([{ name: 'a', ...rec }, { name: 'bad' }])
    assert.equal(ops.count, 1)
    assert.equal(await ops.authenticate('nobody', 'abc'), null)
    assert.equal(await ops.authenticate('a', 'abc'), 'a')
})

test('does not start without operators or allowed hosts', async () => {
    const { store } = await setup()
    const base = { config: { allowedHosts: ['localhost'] }, store, sampler: {}, getInstanceInfo: () => null, decisionLog: {} }
    assert.throws(() => createCalibrationServer({ ...base, operators: createOperators([]) }))
    const one = createOperators([{ name: 'a', ...(await hashToken('x')) }])
    assert.throws(() => createCalibrationServer({ ...base, config: { allowedHosts: [] }, operators: one }))
})

test('peer and Host checks reject with 403 and no body', async () => {
    const { srv } = await setup()
    for (const peer of ['8.8.8.8', '169.254.1.1', '::ffff:8.8.8.8', '2001:db8::1', null]) {
        const r = await call(srv, { url: '/api/calibration/0', peer })
        assert.equal(r.status, 403)
        assert.equal(r.body.length, 0)
    }
    for (const peer of ['::ffff:192.168.1.5', '::1', '10.0.0.2']) {
        assert.equal((await call(srv, { url: '/api/calibration/0', peer })).status, 401)
    }
    const bad = await call(srv, { url: '/api/calibration/0', host: 'evil.example' })
    assert.equal(bad.status, 403)
    assert.equal(bad.body.length, 0)
    assert.equal((await call(srv, { url: '/api/calibration/0', host: 'localhost:8080' })).status, 401)
})

test('login sets a hardened cookie, CSRF is enforced, failures are rate limited', async () => {
    const { srv } = await setup()
    const ok = await login(srv)
    const cookie = ok.r.headers['set-cookie']
    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /SameSite=Strict/)
    assert.match(cookie, /Max-Age=7200/)
    const noCsrf = await call(srv, { method: 'POST', url: '/api/snapshot', body: { instance: 0 }, headers: { cookie: ok.headers.cookie } })
    assert.equal(noCsrf.status, 403)
    const badCsrf = await call(srv, { method: 'POST', url: '/api/snapshot', body: { instance: 0 }, headers: { ...ok.headers, 'x-csrf-token': 'x' } })
    assert.equal(badCsrf.status, 403)
    assert.equal((await call(srv, { url: '/api/calibration/0', headers: { cookie: ok.headers.cookie } })).status, 200)
    for (let i = 0; i < LOGIN_LIMIT; i++) assert.equal((await login(srv, 'wrong')).r.status, 401)
    assert.equal((await login(srv, 'wrong')).r.status, 429)
    assert.equal((await login(srv)).r.status, 429)
})

test('snapshot, reference, save and drift override', async () => {
    const { srv, rows, drift, dir } = await setup()
    const { headers } = await login(srv)
    const snap = json(await call(srv, { method: 'POST', url: '/api/snapshot', body: { instance: 0 }, headers }))
    const img = await call(srv, { url: `/api/snapshot/${snap.id}.jpg`, headers })
    assert.deepEqual(img.body, JPEG)
    const cal = calibration()
    const ref = await call(srv, { method: 'POST', url: '/api/reference', headers, body: { snapshotId: snap.id, regionId: 'r1', state: 's', region: cal.regions[0], noPeopleAck: false } })
    assert.equal(ref.status, 200)
    assert.equal(json(ref).image, 'r1/s.jpg')
    // Unknown Tick_Item: nothing is saved and the Region is named.
    const bad = calibration()
    bad.regions[0].tickItem = 'nope'
    const failed = await call(srv, { method: 'POST', url: '/api/calibration', headers, body: { instance: 0, calibration: bad } })
    assert.equal(failed.status, 422)
    assert.equal(json(failed).issues[0].region, 'A')
    assert.equal(existsSync(join(dir, '0')), false)
    const saved = await call(srv, { method: 'POST', url: '/api/calibration', headers, body: { instance: 0, calibration: cal } })
    assert.equal(saved.status, 200)
    assert.equal(json(saved).version, 'v0001')
    assert.equal(rows[0].kind, 'calibration_saved')
    assert.equal(rows[0].operator, 'sam')
    assert.deepEqual(drift[0], ['recal', 0])
    const got = json(await call(srv, { url: '/api/calibration/0', headers }))
    assert.equal(got.calibration.author, 'sam')
    const ov = await call(srv, { method: 'POST', url: '/api/drift/override', headers, body: { instance: 0 } })
    assert.equal(ov.status, 200)
    assert.deepEqual(drift[1], ['override', 0, 'sam'])
})

test('reference capture is rejected when a person overlaps the Region and stages nothing', async () => {
    const { srv } = await setup({ personBoxes: async () => [{ x: 0, y: 0, w: 0.2, h: 0.2 }] })
    const { headers } = await login(srv)
    const snap = json(await call(srv, { method: 'POST', url: '/api/snapshot', body: { instance: 0 }, headers }))
    const region = calibration().regions[0]
    const r = await call(srv, { method: 'POST', url: '/api/reference', headers, body: { snapshotId: snap.id, regionId: 'r1', state: 's', region } })
    assert.equal(r.status, 409)
    const save = await call(srv, { method: 'POST', url: '/api/calibration', headers, body: { instance: 0, calibration: calibration() } })
    assert.equal(json(save).issues[0].code, 'missing_reference_file')
})

test('without any detector the capture needs the no-people acknowledgement', async () => {
    const { srv } = await setup({ personBoxes: undefined })
    const { headers } = await login(srv)
    const snap = json(await call(srv, { method: 'POST', url: '/api/snapshot', body: { instance: 0 }, headers }))
    const region = calibration().regions[0]
    const body = { snapshotId: snap.id, regionId: 'r1', state: 's', region }
    assert.equal((await call(srv, { method: 'POST', url: '/api/reference', headers, body })).status, 409)
    const ok = await call(srv, { method: 'POST', url: '/api/reference', headers, body: { ...body, noPeopleAck: true } })
    assert.equal(json(ok).acknowledgedNoPeople, true)
})

test('snapshot store keeps 4 items and expires after 10 minutes', async () => {
    let t = 1_000_000
    const { srv } = await setup({ clock: () => t })
    const { headers } = await login(srv)
    const ids = []
    for (let i = 0; i < 5; i++) ids.push(json(await call(srv, { method: 'POST', url: '/api/snapshot', body: { instance: 0 }, headers })).id)
    assert.equal((await call(srv, { url: `/api/snapshot/${ids[0]}.jpg`, headers })).status, 404)
    assert.equal((await call(srv, { url: `/api/snapshot/${ids[4]}.jpg`, headers })).status, 200)
    t += 10 * 60 * 1000 + 1
    assert.equal((await call(srv, { url: `/api/snapshot/${ids[4]}.jpg`, headers })).status, 404)
    t += 2 * 60 * 60 * 1000
    assert.equal((await call(srv, { url: '/api/calibration/0', headers })).status, 401)
})

test('regionOverlapShare', () => {
    const r = { rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }
    assert.equal(regionOverlapShare(r, [{ x: 0, y: 0, w: 1, h: 1 }]), 1)
    assert.equal(regionOverlapShare(r, [{ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }]), 0)
})
