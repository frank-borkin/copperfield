import http from 'node:http'
/**
 * Latest Frame holder (Requirement 22.4, `view-only` frame capture).
 *
 * Keeps one Frame per instance in memory, overwritten each cycle. Frames are never written to
 * disk and never passed to a model. When `port` is set, the latest Frame is served as JPEG on
 * 127.0.0.1 only (`GET /frame/<instance>`). If the port cannot bind, the failure is logged and
 * the holder stays in memory only.
 */
/**
 * @param {Object} [opts]
 * @param {number} [opts.port]                    operatorViewPort; no server when unset
 * @param {(msg: string, err?: Error) => void} [opts.log]
 */
export function createLatestFrameHolder({ port, log = () => {} } = {}) {
    /** @type {Map<number, {bytes: Buffer, mime: string, capturedAtMs: number}>} */
    const frames = new Map()
    let server = null
    let boundPort = null

    function set(instance, frame) {
        frames.set(instance, {
            bytes: frame.bytes,
            mime: frame.mime ?? 'image/jpeg',
            capturedAtMs: frame.capturedAtMs ?? Date.now(),
        })
    }
    const get = (instance) => frames.get(instance) ?? null
    const clear = (instance) => {
        if (instance === undefined) frames.clear()
        else frames.delete(instance)
    }

    function handle(req, res) {
        const match = req.method === 'GET' && /^\/frame\/(\d+)$/.exec(req.url ?? '')
        if (!match) {
            res.writeHead(404).end()
            return
        }
        const frame = frames.get(Number(match[1]))
        if (!frame) {
            res.writeHead(404).end()
            return
        }
        res.writeHead(200, {
            'Content-Type': frame.mime,
            'Content-Length': frame.bytes.length,
            'Cache-Control': 'no-store',
        })
        res.end(frame.bytes)
    }

    /** @returns {Promise<boolean>} true when the HTTP port is bound */
    function start() {
        if (port === undefined || port === null || server) return Promise.resolve(server !== null)
        return new Promise((resolve) => {
            const s = http.createServer(handle)
            s.once('error', (err) => {
                log(`LatestFrameHolder could not bind 127.0.0.1:${port}; memory only`, err)
                resolve(false)
            })
            s.listen(port, '127.0.0.1', () => {
                server = s
                boundPort = s.address().port
                s.on('error', (err) => log('LatestFrameHolder server error', err))
                resolve(true)
            })
        })
    }

    function close() {
        frames.clear()
        const s = server
        server = null
        boundPort = null
        if (!s) return Promise.resolve()
        return new Promise((resolve) => s.close(() => resolve()))
    }

    return { set, get, clear, start, close, port: () => boundPort }
}
