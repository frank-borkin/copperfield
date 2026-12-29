import { spawn } from 'node:child_process'

/**
 * Gesture frame source (Requirements 29.1, 29.4, 29.5, 3.6).
 *
 * One long-running ffmpeg process per instance, on its own RTSP connection and separate from the
 * 5 s sampler. Frames are split from the JPEG pipe on start (FFD8) and end (FFD9) markers and
 * stamped with the monotonic arrival time. One frame is in flight in the consumer; a frame that
 * arrives while it is busy replaces the waiting frame. Nothing is written to a file.
 */

export const MAX_BUFFER_BYTES = 8 * 1024 * 1024
export const RESTART_DELAY_MS = 2000

/** Argument array. The URL is a single argv entry, never shell-parsed. */
export function buildGestureFfmpegArgs(rtspUrl, { frameRate, frameWidth }) {
    return [
        '-rtsp_transport', 'tcp',
        '-i', rtspUrl,
        '-an',
        '-vf', `fps=${frameRate},scale=${frameWidth}:-2`,
        '-q:v', '5',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-',
    ]
}

/**
 * Incremental JPEG splitter. `push(chunk)` returns the complete JPEGs found so far.
 * Bytes before a start marker are discarded; an unbounded partial frame is dropped.
 */
export function createJpegSplitter({ maxBytes = MAX_BUFFER_BYTES } = {}) {
    let buf = Buffer.alloc(0)
    return {
        push(chunk) {
            buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk])
            const out = []
            for (;;) {
                const start = buf.indexOf(Buffer.from([0xff, 0xd8]))
                if (start < 0) {
                    // Keep a trailing 0xFF in case the marker is split across chunks.
                    buf = buf.length > 0 && buf[buf.length - 1] === 0xff ? buf.subarray(buf.length - 1) : Buffer.alloc(0)
                    break
                }
                const end = buf.indexOf(Buffer.from([0xff, 0xd9]), start + 2)
                if (end < 0) {
                    buf = buf.subarray(start)
                    if (buf.length > maxBytes) buf = Buffer.alloc(0)
                    break
                }
                out.push(Buffer.from(buf.subarray(start, end + 2)))
                buf = buf.subarray(end + 2)
            }
            return out
        },
    }
}

/**
 * @param {Object} opts
 * @param {string} opts.rtspUrl
 * @param {number} opts.frameRate
 * @param {number} opts.frameWidth
 * @param {(frame: {jpeg: Buffer, arrivedMs: number}) => Promise<void>|void} opts.onFrame
 *   called with one frame at a time; the next frame is delivered after it settles
 * @param {{error?: Function, warn?: Function}} [opts.logger]
 * @param {() => number} [opts.monotonic]
 * @param {typeof spawn} [opts.spawnFn]
 * @param {(fn: Function, ms: number) => any} [opts.setTimer]
 * @param {(handle: any) => void} [opts.clearTimer]
 * @param {number} [opts.restartDelayMs]
 */
export function createGestureFrameSource({
    rtspUrl,
    frameRate,
    frameWidth,
    onFrame,
    logger = console,
    monotonic = () => Number(process.hrtime.bigint() / 1_000_000n),
    spawnFn = spawn,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    restartDelayMs = RESTART_DELAY_MS,
}) {
    if (typeof rtspUrl !== 'string' || !rtspUrl) throw new Error('rtspUrl is required')
    if (!Number.isFinite(frameRate) || frameRate <= 0) throw new Error('frameRate must be a positive number')
    if (!Number.isFinite(frameWidth) || frameWidth <= 0) throw new Error('frameWidth must be a positive number')
    if (typeof onFrame !== 'function') throw new Error('onFrame is required')

    let running = false
    let child = null
    let restartTimer = null
    let busy = false
    let waiting = null
    let generation = 0
    let dropped = 0

    async function deliver(frame) {
        busy = true
        let next = frame
        while (next) {
            waiting = null
            try {
                await onFrame(next)
            } catch (err) {
                logger.error?.('gesture frame consumer failed', err)
            }
            next = running ? waiting : null
        }
        waiting = null
        busy = false
    }

    function accept(jpeg) {
        const frame = { jpeg, arrivedMs: monotonic() }
        if (busy) {
            if (waiting) dropped += 1
            waiting = frame
            return
        }
        void deliver(frame)
    }

    function launch() {
        const gen = generation
        const splitter = createJpegSplitter()
        const proc = spawnFn('ffmpeg', buildGestureFfmpegArgs(rtspUrl, { frameRate, frameWidth }), {
            stdio: ['ignore', 'pipe', 'ignore'],
        })
        child = proc
        proc.stdout.on('data', (chunk) => {
            if (gen !== generation) return
            for (const jpeg of splitter.push(chunk)) accept(jpeg)
        })
        const onEnd = (err) => {
            if (gen !== generation) return
            child = null
            if (err) logger.warn?.('gesture ffmpeg failed', err)
            if (!running) return
            restartTimer = setTimer(() => {
                restartTimer = null
                if (running && gen === generation) launch()
            }, restartDelayMs)
        }
        proc.on('error', onEnd)
        proc.on('close', () => onEnd(null))
    }

    return {
        start() {
            if (running) return
            running = true
            generation += 1
            launch()
        },
        stop() {
            if (!running) return
            running = false
            generation += 1
            waiting = null
            if (restartTimer !== null) clearTimer(restartTimer)
            restartTimer = null
            if (child) {
                try {
                    child.kill('SIGKILL')
                } catch {
                    // already gone
                }
                child = null
            }
        },
        isRunning: () => running,
        /** Frames replaced while the consumer was busy. */
        droppedCount: () => dropped,
    }
}
