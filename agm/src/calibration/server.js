import http from 'node:http'
import nodeFs from 'node:fs'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isLocalAddress, hostAllowed } from '../localHostGuard.js'
import { rasterise, GRID, validateCalibration } from './validate.js'
import { versionNumber } from './schema.js'
import { createMaskedExtractor } from '../region/cropBuilder.js'
/**
 * Calibration_Tool server (Requirements 34.8, 35.1 to 35.9, 38.4, 38.5).
 *
 * Plain `node:http`, no remote client imported. Every request is checked in this order:
 *  1. peer address with `isLocalAddress` (IPv4-mapped unwrapped): otherwise 403, no body;
 *  2. `Host` header against `allowedHosts` (DNS rebinding defence): otherwise 403, no body;
 *  3. static page assets, and `POST /api/login`;
 *  4. a session cookie (`HttpOnly`, `SameSite=Strict`, 2 hour life): otherwise 401, no body;
 *  5. `X-CSRF-Token` on every state-changing route: otherwise 403, no body.
 * Snapshots live in memory only (4 items, 10 minutes). Nothing sensitive is logged.
 *
 * Box convention for `personBoxes` and `faceBoxes`: each returns an array of `{x, y, w, h}` in
 * normalised frame coordinates, or null when the detector is unavailable.
 */
export const SESSION_COOKIE = 'agm_session'
export const SESSION_TTL_MS = 2 * 60 * 60 * 1000
export const SNAPSHOT_TTL_MS = 10 * 60 * 1000
export const SNAPSHOT_MAX = 4
export const LOGIN_LIMIT = 5
export const LOGIN_WINDOW_MS = 60 * 1000
const MAX_BODY = 512 * 1024
const MAX_SESSIONS = 50
const MAX_STAGED = 64
const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/
const SAFE_IMAGE = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)?\.jpg$/
const HEX32 = /^[0-9a-f]{32}$/
const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), 'ui')
const STATIC = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/index.html': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const token = () => randomBytes(32).toString('hex')
function safeEqual(a, b) {
    const x = Buffer.from(String(a ?? ''))
    const y = Buffer.from(String(b ?? ''))
    if (x.length !== y.length) {
        timingSafeEqual(x, x)
        return false
    }
    return timingSafeEqual(x, y)
}
/** Host header without its port, or '' when malformed. */
export function hostnameOf(header) {
    if (typeof header !== 'string' || header === '') return ''
    if (header.startsWith('[')) {
        const end = header.indexOf(']')
        return end < 0 ? '' : header.slice(0, end + 1)
    }
    const parts = header.split(':')
    return parts.length > 2 ? '' : parts[0]
}
function peerKey(addr) {
    return typeof addr === 'string' ? addr.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1') : ''
}
function parseCookies(header) {
    const out = {}
    if (typeof header !== 'string') return out
    for (const part of header.split(';')) {
        const i = part.indexOf('=')
        if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim()
    }
    return out
}
const unit = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
/** Geometry check for a Region sent with a reference capture. */
function validGeometry(region) {
    if (region === null || typeof region !== 'object') return false
    if (region.rect !== undefined && region.polygon === undefined) {
        const { x, y, w, h } = region.rect ?? {}
        return [x, y, w, h].every(unit) && w > 0 && h > 0 && x + w <= 1 + 1e-9 && y + h <= 1 + 1e-9
    }
    if (region.polygon !== undefined && region.rect === undefined) {
        const p = region.polygon
        return Array.isArray(p) && p.length >= 3 && p.every((v) => Array.isArray(v) && v.length === 2 && unit(v[0]) && unit(v[1]))
    }
    return false
}
/** Share of the Region's raster cells covered by at least one normalised box. */
export function regionOverlapShare(region, boxes) {
    const mask = rasterise(region)
    let masked = 0
    let covered = 0
    for (let r = 0; r < GRID; r++) {
        const cy = (r + 0.5) / GRID
        for (let c = 0; c < GRID; c++) {
            if (!mask[r * GRID + c]) continue
            masked++
            const cx = (c + 0.5) / GRID
            if (boxes.some((b) => cx >= b.x && cx < b.x + b.w && cy >= b.y && cy < b.y + b.h)) covered++
        }
    }
    return masked === 0 ? 0 : covered / masked
}
function imageName(state) {
    const s = String(state)
    const clean = s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'state'
    return clean === s ? clean : `${clean}-${sha256(Buffer.from(s)).slice(0, 8)}`
}
/**
 * @param {Object} o
 * @param {{ bind?: string, port?: number, allowedHosts: string[] }} o.config
 * @param {{ count: number, authenticate: (name: string, token: string) => Promise<string|null> }} o.operators
 * @param {ReturnType<import('./store.js').createCalibrationStore>} o.store
 * @param {{ captureOnce: (instance: number) => Promise<Buffer> }} o.sampler
 * @param {(instance: number) => ({ game: string, cameraId: string, tickItems: any }|null)} o.getInstanceInfo
 * @param {{ occlusion?: { personOverlapFraction?: number } }} [o.regionCfg]
 * @param {(bytes: Buffer) => Promise<Array<object>|null>} [o.personBoxes]
 * @param {(bytes: Buffer) => Promise<Array<object>|null>} [o.faceBoxes]
 * @param {(bytes: Buffer, region: object) => Promise<Buffer>} [o.extract]
 * @param {{ recalibrated: Function, override: Function }} [o.driftMonitor]
 * @param {{ write: Function }} o.decisionLog
 */
export function createCalibrationServer({
    config,
    operators,
    store,
    sampler,
    getInstanceInfo,
    regionCfg = {},
    personBoxes,
    faceBoxes,
    extract = createMaskedExtractor(),
    driftMonitor,
    decisionLog,
    clock = Date.now,
    logger = console,
    fs = nodeFs,
}) {
    if (!operators || !(operators.count > 0)) {
        throw new Error('Calibration_Tool needs at least one configured Operator')
    }
    if (!Array.isArray(config?.allowedHosts) || config.allowedHosts.length === 0) {
        throw new Error('Calibration_Tool needs a non-empty allowedHosts list')
    }
    const allowedHosts = config.allowedHosts
    const overlapLimit = regionCfg?.occlusion?.personOverlapFraction ?? 0
    const sessions = new Map() // cookie value -> { operator, csrf, expires, staged: Map }
    const snapshots = new Map() // id -> { bytes, instance, expires }
    const failures = new Map() // peer -> [timestamps]

    const sweepSessions = () => {
        const now = clock()
        for (const [k, s] of sessions) if (s.expires <= now) sessions.delete(k)
    }
    const sweepSnapshots = () => {
        const now = clock()
        for (const [k, s] of snapshots) if (s.expires <= now) snapshots.delete(k)
    }
    function loginBlocked(peer) {
        const now = clock()
        const recent = (failures.get(peer) ?? []).filter((t) => now - t < LOGIN_WINDOW_MS)
        if (recent.length) failures.set(peer, recent)
        else failures.delete(peer)
        return recent.length >= LOGIN_LIMIT
    }
    function recordFailure(peer) {
        const list = failures.get(peer) ?? []
        list.push(clock())
        failures.set(peer, list)
    }
    function send(res, status, body, headers = {}) {
        const base = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }
        if (body === undefined) {
            res.writeHead(status, base)
            res.end()
        } else if (Buffer.isBuffer(body)) {
            res.writeHead(status, { ...base, 'content-length': body.length })
            res.end(body)
        } else {
            const text = JSON.stringify(body)
            res.writeHead(status, { ...base, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
            res.end(text)
        }
    }
    function readJson(req) {
        return new Promise((resolve, reject) => {
            const type = String(req.headers['content-type'] ?? '')
            if (!type.toLowerCase().startsWith('application/json')) return reject(Object.assign(new Error('type'), { status: 415 }))
            const chunks = []
            let size = 0
            req.on('data', (c) => {
                size += c.length
                if (size > MAX_BODY) {
                    reject(Object.assign(new Error('large'), { status: 413 }))
                    req.destroy()
                    return
                }
                chunks.push(c)
            })
            req.on('error', reject)
            req.on('end', () => {
                try {
                    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')
                    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('shape')
                    resolve(v)
                } catch {
                    reject(Object.assign(new Error('json'), { status: 400 }))
                }
            })
        })
    }
    const instanceOf = (value) => {
        const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
        if (!Number.isInteger(n) || n < 0) return null
        const info = getInstanceInfo(n)
        return info ? { instance: n, info } : null
    }
    function serveStatic(res, name, type) {
        try {
            send(res, 200, fs.readFileSync(join(UI_DIR, name)), { 'content-type': type })
        } catch {
            send(res, 404)
        }
    }
    async function login(req, res, peer) {
        if (loginBlocked(peer)) return send(res, 429, { error: 'too_many_attempts' }, { 'retry-after': '60' })
        const body = await readJson(req)
        const name = await operators.authenticate(body.name, body.token)
        if (!name) {
            recordFailure(peer)
            logger.warn?.(`calibration tool: failed login from ${peer}`)
            return send(res, 401, { error: 'invalid_credentials' })
        }
        sweepSessions()
        if (sessions.size >= MAX_SESSIONS) {
            const oldest = sessions.keys().next().value
            sessions.delete(oldest)
        }
        const id = token()
        const csrf = token()
        sessions.set(id, { operator: name, csrf, expires: clock() + SESSION_TTL_MS, staged: new Map() })
        send(res, 200, { operator: name, csrfToken: csrf }, {
            'set-cookie': `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
        })
    }
    async function snapshotRoute(req, res) {
        const target = instanceOf((await readJson(req)).instance)
        if (!target) return send(res, 404, { error: 'unknown_instance' })
        let bytes
        try {
            bytes = await sampler.captureOnce(target.instance)
        } catch {
            return send(res, 502, { error: 'capture_failed' })
        }
        sweepSnapshots()
        while (snapshots.size >= SNAPSHOT_MAX) snapshots.delete(snapshots.keys().next().value)
        const id = randomBytes(16).toString('hex')
        snapshots.set(id, { bytes, instance: target.instance, expires: clock() + SNAPSHOT_TTL_MS })
        send(res, 200, { id, instance: target.instance })
    }
    function validationInput(body, session, target) {
        const cal = body.calibration
        if (cal === null || typeof cal !== 'object' || Array.isArray(cal)) return null
        return {
            ...cal,
            game: target.info.game,
            camera: target.info.cameraId,
            instanceId: target.instance,
            author: session.operator,
            capturedAt: typeof cal.capturedAt === 'string' && cal.capturedAt ? cal.capturedAt : new Date(clock()).toISOString(),
            version: typeof cal.version === 'string' && versionNumber(cal.version) !== null ? cal.version : 'v0000',
        }
    }
    async function referenceRoute(req, res, session) {
        const body = await readJson(req)
        const { snapshotId, regionId, state, region } = body
        if (typeof snapshotId !== 'string' || !HEX32.test(snapshotId)) return send(res, 400, { error: 'bad_snapshot_id' })
        if (typeof regionId !== 'string' || !SAFE_SEGMENT.test(regionId)) return send(res, 400, { error: 'bad_region_id' })
        if (typeof state !== 'string' || state === '' || state.length > 80) return send(res, 400, { error: 'bad_state' })
        if (!validGeometry(region)) return send(res, 400, { error: 'bad_region' })
        sweepSnapshots()
        const snap = snapshots.get(snapshotId)
        if (!snap) return send(res, 404, { error: 'unknown_snapshot' })
        let boxes = null
        let faceMode = false
        let acknowledged = false
        if (personBoxes) boxes = await personBoxes(snap.bytes).catch(() => null)
        if (!Array.isArray(boxes) && faceBoxes) {
            boxes = await faceBoxes(snap.bytes).catch(() => null)
            faceMode = Array.isArray(boxes)
        }
        if (Array.isArray(boxes)) {
            const share = regionOverlapShare(region, boxes)
            if (faceMode ? share > 0 : share > overlapLimit) {
                return send(res, 409, { error: 'person_in_region', message: 'A person is in this Region. Clear the room and capture again.' })
            }
        } else if (body.noPeopleAck === true) {
            acknowledged = true
        } else {
            return send(res, 409, { error: 'ack_required', message: 'No person detector is available. Confirm that no people are in view.' })
        }
        let bytes
        try {
            bytes = await extract(snap.bytes, region)
        } catch {
            return send(res, 422, { error: 'crop_failed' })
        }
        const image = `${regionId}/${imageName(state)}.jpg`
        if (!session.staged.has(image) && session.staged.size >= MAX_STAGED) return send(res, 429, { error: 'too_many_staged' })
        const hash = sha256(bytes)
        session.staged.set(image, { bytes, sha256: hash, acknowledgedNoPeople: acknowledged })
        send(res, 200, { image, sha256: hash, acknowledgedNoPeople: acknowledged })
    }
    /** Attach staged or carried-over bytes for every reference. Returns { files, issues }. */
    function collectFiles(cal, session, target) {
        const files = []
        const issues = []
        const seen = new Set()
        const active = store.loadActive(target.instance, target.info.cameraId)
        const refs = []
        for (const region of cal.regions ?? []) {
            for (const s of region?.states ?? []) if (s?.reference && !s.reference.expired) refs.push([region.name ?? region.id ?? null, s.reference])
        }
        if (cal.driftReference?.image && !cal.driftReference.expired) refs.push([null, cal.driftReference])
        for (const [label, ref] of refs) {
            const image = ref.image
            if (typeof image !== 'string' || !SAFE_IMAGE.test(image)) {
                issues.push({ region: label, code: 'bad_reference_path', message: 'reference image path is not allowed' })
                continue
            }
            let bytes = session.staged.get(image)?.bytes
            if (!bytes && active.ok) {
                try {
                    bytes = fs.readFileSync(join(active.baseDir, image))
                } catch {
                    bytes = undefined
                }
            }
            if (!bytes) {
                issues.push({ region: label, code: 'missing_reference_file', message: `reference file ${image} was not captured` })
                continue
            }
            ref.sha256 = sha256(bytes)
            if (!seen.has(image)) {
                seen.add(image)
                files.push({ path: image, bytes })
            }
        }
        return { files, issues }
    }
    async function saveRoute(req, res, session) {
        const body = await readJson(req)
        const target = instanceOf(body.instance)
        if (!target) return send(res, 404, { error: 'unknown_instance' })
        const cal = validationInput(body, session, target)
        if (!cal) return send(res, 400, { error: 'bad_calibration' })
        const { files, issues } = collectFiles(cal, session, target)
        if (issues.length) return send(res, 422, { ok: false, issues })
        let result
        try {
            result = store.save(target.instance, target.info.cameraId, cal, { tickItems: target.info.tickItems, cfg: regionCfg, files })
        } catch (err) {
            logger.error?.(`calibration tool: save failed: ${err?.message ?? 'error'}`)
            return send(res, 500, { error: 'save_failed' })
        }
        if (!result.ok) return send(res, 422, { ok: false, issues: result.issues })
        session.staged.clear()
        try {
            decisionLog.write({
                kind: 'calibration_saved',
                instance: target.instance,
                sessionId: null,
                regionVersion: versionNumber(result.version),
                operator: session.operator,
                ts: clock(),
            })
        } catch (err) {
            logger.error?.(`calibration tool: Decision_Log write failed: ${err?.message ?? 'error'}`)
        }
        try {
            driftMonitor?.recalibrated(target.instance)
        } catch (err) {
            logger.error?.(`calibration tool: drift clear failed: ${err?.message ?? 'error'}`)
        }
        send(res, 200, { ok: true, version: result.version })
    }
    async function route(req, res, session, path) {
        const method = req.method
        let m
        if (method === 'POST' && path === '/api/snapshot') return snapshotRoute(req, res)
        if (method === 'GET' && (m = /^\/api\/snapshot\/([0-9a-f]{32})\.jpg$/.exec(path))) {
            sweepSnapshots()
            const snap = snapshots.get(m[1])
            return snap ? send(res, 200, snap.bytes, { 'content-type': 'image/jpeg' }) : send(res, 404)
        }
        if (method === 'GET' && (m = /^\/api\/calibration\/(\d+)$/.exec(path))) {
            const target = instanceOf(m[1])
            if (!target) return send(res, 404, { error: 'unknown_instance' })
            const active = store.loadActive(target.instance, target.info.cameraId)
            return send(res, 200, {
                instance: target.instance,
                game: target.info.game,
                camera: target.info.cameraId,
                version: active.ok ? active.version : null,
                calibration: active.ok ? active.calibration : null,
                tickItems: target.info.tickItems,
            })
        }
        if (method === 'POST' && path === '/api/calibration/validate') {
            const body = await readJson(req)
            const target = instanceOf(body.instance)
            if (!target) return send(res, 404, { error: 'unknown_instance' })
            const cal = validationInput(body, session, target)
            if (!cal) return send(res, 400, { error: 'bad_calibration' })
            const r = validateCalibration(cal, { tickItems: target.info.tickItems, cfg: regionCfg, now: clock() })
            return send(res, 200, { ok: r.ok, issues: r.ok ? [] : r.issues })
        }
        if (method === 'POST' && path === '/api/reference') return referenceRoute(req, res, session)
        if (method === 'POST' && path === '/api/calibration') return saveRoute(req, res, session)
        if (method === 'POST' && path === '/api/drift/override') {
            const target = instanceOf((await readJson(req)).instance)
            if (!target) return send(res, 404, { error: 'unknown_instance' })
            if (!driftMonitor) return send(res, 503, { error: 'drift_monitor_unavailable' })
            driftMonitor.override(target.instance, session.operator)
            return send(res, 200, { ok: true })
        }
        if (method === 'POST' && path === '/api/logout') {
            for (const [k, s] of sessions) if (s === session) sessions.delete(k)
            return send(res, 200, { ok: true }, { 'set-cookie': `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` })
        }
        return send(res, 404)
    }
    /** Request handler. Callable directly in tests with a `{ method, url, headers, socket }` request. */
    async function handler(req, res) {
        try {
            const addr = req.socket?.remoteAddress
            if (!isLocalAddress(addr)) return send(res, 403)
            if (!hostAllowed(hostnameOf(req.headers?.host), allowedHosts)) return send(res, 403)
            const path = String(req.url ?? '').split('?')[0]
            const method = req.method
            if (method === 'GET' && STATIC[path]) return serveStatic(res, ...STATIC[path])
            if (method === 'POST' && path === '/api/login') return await login(req, res, peerKey(addr))
            sweepSessions()
            const cookie = parseCookies(req.headers?.cookie)[SESSION_COOKIE]
            const session = typeof cookie === 'string' ? sessions.get(cookie) : undefined
            if (!session) return send(res, 401)
            if (method !== 'GET' && method !== 'HEAD' && !safeEqual(req.headers?.['x-csrf-token'], session.csrf)) {
                return send(res, 403)
            }
            return await route(req, res, session, path)
        } catch (err) {
            if (err?.status) return send(res, err.status, { error: 'bad_request' })
            logger.error?.(`calibration tool: request failed: ${err?.message ?? 'error'}`)
            if (!res.headersSent) send(res, 500, { error: 'internal' })
        }
    }
    let server = null
    return {
        handler,
        /** Start listening. Refuses a bind address that is not loopback or private LAN. */
        listen() {
            const bind = config.bind ?? '127.0.0.1'
            if (!isLocalAddress(bind)) return Promise.reject(new Error('Calibration_Tool bind must be loopback or private LAN'))
            return new Promise((resolve, reject) => {
                server = http.createServer(handler)
                server.once('error', reject)
                server.listen(config.port ?? 0, bind, () => resolve(server.address()))
            })
        },
        close() {
            return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()))
        },
    }
}
