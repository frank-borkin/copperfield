import { spawn } from 'node:child_process'
/**
 * Tiled capture: one Frame from each camera, placed side by side (1 x N, in the configured order)
 * in a single JPEG. Every tile has the same fixed size, so calibration regions drawn on the tiled
 * image stay valid.
 *
 * Each camera is grabbed by its own ffmpeg process, in parallel, as raw RGB at tile size. A camera
 * that fails leaves a black tile, so one dead feed does not stop the others. If every camera
 * fails the capture rejects, and the frame sampler's normal failure handling applies. A second
 * ffmpeg process encodes the joined image to JPEG. All arguments are arrays, never shell-parsed.
 */
export const DEFAULT_TILE_WIDTH = 1280
export const DEFAULT_TILE_HEIGHT = 720
const CAPTURE_TIMEOUT_MS = 4000
const BYTES_PER_PIXEL = 3
/** Argument array for one camera: a single raw RGB tile, scaled to fit and padded with black. */
export function buildTileGrabArgs(rtspUrl, { width, height }) {
    return [
        '-rtsp_transport', 'tcp',
        '-i', rtspUrl,
        '-an',
        '-frames:v', '1',
        '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
        '-pix_fmt', 'rgb24',
        '-f', 'rawvideo',
        '-',
    ]
}
/** Argument array that turns the joined raw RGB image on stdin into one JPEG on stdout. */
export function buildTileEncodeArgs({ width, height }) {
    return [
        '-f', 'rawvideo',
        '-pix_fmt', 'rgb24',
        '-s', `${width}x${height}`,
        '-i', '-',
        '-frames:v', '1',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-',
    ]
}
/** Places equally sized raw RGB tiles side by side. A null tile becomes black. */
export function joinTiles(tiles, { width, height }) {
    const n = tiles.length
    const rowBytes = width * BYTES_PER_PIXEL
    const out = Buffer.alloc(rowBytes * n * height)
    for (let t = 0; t < n; t++) {
        const tile = tiles[t]
        if (!tile) continue
        for (let y = 0; y < height; y++) {
            tile.copy(out, (y * n + t) * rowBytes, y * rowBytes, (y + 1) * rowBytes)
        }
    }
    return out
}
function run(spawnFn, args, { input, timeoutMs }) {
    return new Promise((resolve, reject) => {
        let settled = false
        const chunks = []
        const child = spawnFn('ffmpeg', args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'] })
        const done = (err, value) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            if (err) reject(err)
            else resolve(value)
        }
        const timer = setTimeout(() => {
            child.kill('SIGKILL')
            done(new Error('capture timed out'))
        }, timeoutMs)
        child.stdout.on('data', (c) => chunks.push(c))
        child.on('error', (err) => done(err))
        child.on('close', (code) => {
            const bytes = Buffer.concat(chunks)
            if (code === 0 && bytes.length > 0) done(null, bytes)
            else done(new Error(`ffmpeg exited with code ${code}`))
        })
        if (input) {
            child.stdin.on('error', () => {})
            child.stdin.end(input)
        }
    })
}
/**
 * @param {Object} opts
 * @param {string[]} opts.cameras  camera URLs, in tile order, left to right
 * @param {number} [opts.tileWidth]
 * @param {number} [opts.tileHeight]
 * @param {{warn?: Function}} [opts.logger]
 * @returns {() => Promise<Buffer>} resolves with the JPEG bytes
 */
export function createTiledCapture({
    cameras,
    tileWidth = DEFAULT_TILE_WIDTH,
    tileHeight = DEFAULT_TILE_HEIGHT,
    logger = console,
    spawnFn = spawn,
    timeoutMs = CAPTURE_TIMEOUT_MS,
}) {
    if (!Array.isArray(cameras) || cameras.length === 0) throw new Error('cameras must be a non-empty array')
    const size = { width: tileWidth, height: tileHeight }
    const tileBytes = tileWidth * tileHeight * BYTES_PER_PIXEL
    // Camera positions that are currently failing, so each outage is logged once.
    const down = new Set()
    return async function captureTiled() {
        const tiles = await Promise.all(
            cameras.map(async (url, i) => {
                try {
                    const raw = await run(spawnFn, buildTileGrabArgs(url, size), { timeoutMs })
                    if (raw.length !== tileBytes) throw new Error(`unexpected frame size ${raw.length}`)
                    if (down.delete(i)) logger.warn?.(`AGM warning: camera ${i + 1} of ${cameras.length} is back`)
                    return raw
                } catch (err) {
                    if (!down.has(i)) {
                        down.add(i)
                        logger.warn?.(`AGM warning: camera ${i + 1} of ${cameras.length} failed (${err.message}); using a black tile`)
                    }
                    return null
                }
            })
        )
        if (tiles.every((t) => t === null)) throw new Error('all cameras failed')
        const joined = joinTiles(tiles, size)
        return run(spawnFn, buildTileEncodeArgs({ width: tileWidth * cameras.length, height: tileHeight }), {
            input: joined,
            timeoutMs,
        })
    }
}
