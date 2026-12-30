import { spawn } from 'node:child_process'

/**
 * Frame sampler (Requirements 3.1 to 3.5, 22.4).
 *
 * Captures one Frame per instance every `frameIntervalSec` while the mirrored state is `running`.
 * Fire times are `start + n * interval` on a monotonic clock, so they do not drift. Capture runs
 * ffmpeg through `spawn` with an argument array (no shell), `-an` (no audio) and a 4 s timeout.
 *
 * Text_Only_Mode follows `textOnly.frameCapture`: `skip` creates no scheduler; `view-only`
 * captures and hands each Frame only to the in-memory LatestFrameHolder, never to the frame
 * store or a model. Six consecutive failures raise the camera alert once.
 */

export const CAPTURE_TIMEOUT_MS = 4000
export const ALERT_AFTER_FAILURES = 6

/** Argument array for one JPEG capture. The URL is a single argv entry, never shell-parsed. */
export function buildFfmpegArgs(rtspUrl) {
    return [
        '-rtsp_transport', 'tcp',
        '-i', rtspUrl,
        '-an',
        '-frames:v', '1',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-',
    ]
}

/**
 * Default capture port: runs ffmpeg and resolves with the JPEG bytes, or rejects on a non-zero
 * exit, empty output, spawn error or timeout.
 * @param {string} rtspUrl
 * @param {{ timeoutMs?: number, spawnFn?: typeof spawn }} [opts]
 * @returns {Promise<Buffer>}
 */
export function captureWithFfmpeg(rtspUrl, { timeoutMs = CAPTURE_TIMEOUT_MS, spawnFn = spawn } = {}) {
    return new Promise((resolve, reject) => {
        let settled = false
        const chunks = []
        const child = spawnFn('ffmpeg', buildFfmpegArgs(rtspUrl), {
            stdio: ['ignore', 'pipe', 'ignore'],
        })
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
    })
}

/**
 * @param {Object} opts
 * @param {{instance: number, rtspUrl: string, capture?: () => Promise<Buffer>}[]} opts.instances
 *   enabled instances only. An optional per-instance `capture` (for example a tiled multi-camera
 *   capture) replaces the default capture for that instance.
 * @param {number} opts.frameIntervalSec
 * @param {'vision'|'text-only'} opts.decisionMode
 * @param {'skip'|'view-only'} [opts.frameCapture]   used in text-only mode, default 'skip'
 * @param {{current: (instance: number) => string|null}} opts.sessions
 * @param {{save: Function}} [opts.frameStore]       required in vision mode
 * @param {{set: Function}} [opts.holder]            required for text-only view-only
 * @param {{write: Function}} opts.decisionLog
 * @param {{error?: Function, warn?: Function}} [opts.logger]
 * @param {string} [opts.webhookUrl]
 * @param {(url: string, init: object) => Promise<any>} [opts.fetchFn]
 * @param {() => number} [opts.monotonic]            monotonic milliseconds
 * @param {() => number} [opts.clock]                epoch milliseconds
 * @param {(fn: Function, ms: number) => any} [opts.setTimer]
 * @param {(handle: any) => void} [opts.clearTimer]
 * @param {(rtspUrl: string) => Promise<Buffer>} [opts.capture]
 * @param {(frame: {instance: number, bytes: Buffer, mime: string, capturedAtMs: number}) => any} [opts.onFrame]
 *   in-memory analysis callback, called with each scheduled Frame after the store/holder step
 */
export function createFrameSampler({
    instances,
    frameIntervalSec,
    decisionMode,
    frameCapture = 'skip',
    sessions,
    frameStore,
    holder,
    decisionLog,
    logger = console,
    webhookUrl,
    fetchFn = globalThis.fetch,
    monotonic = () => Number(process.hrtime.bigint() / 1_000_000n),
    clock = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    capture = captureWithFfmpeg,
    onFrame,
}) {
    if (!Number.isFinite(frameIntervalSec) || frameIntervalSec <= 0) {
        throw new Error('frameIntervalSec must be a positive number')
    }
    const intervalMs = frameIntervalSec * 1000
    const textOnly = decisionMode === 'text-only'
    const enabled = !textOnly || frameCapture === 'view-only'
    if (enabled && !textOnly && !frameStore) throw new Error('frameStore is required in vision mode')
    if (enabled && textOnly && !holder) throw new Error('holder is required for view-only capture')

    /** @type {Map<number, {rtspUrl: string, running: boolean, token: number, timer: any,
     *   startMs: number, n: number, failures: number, alerted: boolean, health: string}>} */
    const slots = new Map()
    const healthListeners = new Set()
    for (const inst of instances) {
        slots.set(inst.instance, {
            rtspUrl: inst.rtspUrl,
            capture: inst.capture,
            running: false,
            token: 0,
            timer: null,
            startMs: 0,
            n: 0,
            failures: 0,
            alerted: false,
            health: 'ok',
        })
    }

    function setHealth(instance, slot, health) {
        if (slot.health === health) return
        slot.health = health
        for (const fn of healthListeners) {
            try {
                fn(instance, health)
            } catch (err) {
                logger.error?.('frame sampler health listener failed', err)
            }
        }
    }

    function logEntry(instance, entry) {
        const sessionId = sessions.current(instance)
        if (sessionId === null) {
            // Decision_Log needs a session id for these kinds; the state mirror closed it already.
            logger.error?.(`frame sampler: ${entry.kind} for instance ${instance} (no open session)`)
            return
        }
        try {
            decisionLog.write({ ...entry, sessionId, instance, ts: clock() })
        } catch (err) {
            logger.error?.('frame sampler could not write the Decision_Log', err)
        }
    }

    async function postWebhook(instance) {
        if (!webhookUrl || typeof fetchFn !== 'function') return
        try {
            // Instance number and time only (Requirement 3.4).
            await fetchFn(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ instance, time: new Date(clock()).toISOString() }),
            })
        } catch (err) {
            logger.warn?.('camera alert webhook failed', err)
        }
    }

    function raiseAlert(instance) {
        logger.error?.(`camera alert: instance ${instance} had ${ALERT_AFTER_FAILURES} consecutive capture failures`)
        logEntry(instance, {
            kind: 'agm_alert',
            action: 'camera_unavailable',
            text: `${ALERT_AFTER_FAILURES} consecutive capture failures`,
        })
        void postWebhook(instance)
    }

    function onFailure(instance, slot, err) {
        slot.failures += 1
        logEntry(instance, {
            kind: 'capture_failure',
            text: String(err?.message ?? err).slice(0, 200),
        })
        if (slot.failures >= ALERT_AFTER_FAILURES) {
            setHealth(instance, slot, 'camera_unavailable')
            if (!slot.alerted) {
                slot.alerted = true
                raiseAlert(instance)
            }
        }
    }

    function onSuccess(instance, slot, bytes) {
        slot.failures = 0
        slot.alerted = false
        setHealth(instance, slot, 'ok')
        if (textOnly) {
            holder.set(instance, { bytes, mime: 'image/jpeg', capturedAtMs: clock() })
            return
        }
        const sessionId = sessions.current(instance)
        if (sessionId === null) return
        frameStore.save({ sessionId, instance, bytes })
    }

    /** Hand a scheduled Frame to the in-memory analysis callback; a throwing callback is logged only. */
    function emitFrame(instance, bytes) {
        if (typeof onFrame !== 'function') return
        try {
            const r = onFrame({ instance, bytes, mime: 'image/jpeg', capturedAtMs: clock() })
            if (r && typeof r.catch === 'function') {
                r.catch((err) => logger.error?.('frame sampler onFrame callback failed', err))
            }
        } catch (err) {
            logger.error?.('frame sampler onFrame callback failed', err)
        }
    }

    async function fire(instance, slot, token) {
        // Schedule the next fire first, so a slow capture does not shift the grid.
        scheduleNext(instance, slot, token)
        let bytes
        try {
            bytes = await (slot.capture ? slot.capture() : capture(slot.rtspUrl))
        } catch (err) {
            if (slot.running && slot.token === token) onFailure(instance, slot, err)
            return
        }
        // Discard a result that arrives after the timer stopped.
        if (!slot.running || slot.token !== token) return
        try {
            onSuccess(instance, slot, bytes)
        } catch (err) {
            logger.error?.('frame sampler could not store a frame', err)
        }
        emitFrame(instance, bytes)
    }

    function scheduleNext(instance, slot, token) {
        if (!slot.running || slot.token !== token) return
        const dueMs = slot.startMs + slot.n * intervalMs
        slot.n += 1
        const delay = Math.max(0, dueMs - monotonic())
        slot.timer = setTimer(() => {
            slot.timer = null
            if (!slot.running || slot.token !== token) return
            void fire(instance, slot, token)
        }, delay)
    }

    function startSlot(instance, slot) {
        if (slot.running) return
        slot.running = true
        slot.token += 1
        slot.startMs = monotonic()
        slot.n = 0
        slot.failures = 0
        slot.alerted = false
        scheduleNext(instance, slot, slot.token)
    }

    function stopSlot(slot) {
        if (!slot.running) return
        slot.running = false
        slot.token += 1
        if (slot.timer !== null) clearTimer(slot.timer)
        slot.timer = null
    }

    return {
        /** Feed the mirrored server state. Captures run only while it is `running`. */
        setState(instance, state) {
            const slot = slots.get(instance)
            if (!slot || !enabled) return
            if (state === 'running') startSlot(instance, slot)
            else stopSlot(slot)
        },
        /**
         * One on-demand capture for the Calibration_Tool snapshot. Uses the same ffmpeg call
         * (`-an`, 4 s timeout). It does not touch the schedule, failure count, health or alert,
         * and does not store the bytes or call `onFrame`.
         * @returns {Promise<Buffer>}
         */
        async captureOnce(instance) {
            const slot = slots.get(instance)
            if (!slot) throw new Error(`unknown instance ${instance}`)
            return slot.capture ? slot.capture() : capture(slot.rtspUrl)
        },
        /** @returns {'ok'|'camera_unavailable'|null} null for an unknown instance */
        health(instance) {
            return slots.get(instance)?.health ?? null
        },
        onHealth(fn) {
            healthListeners.add(fn)
            return () => healthListeners.delete(fn)
        },
        isRunning(instance) {
            return slots.get(instance)?.running ?? false
        },
        stop() {
            for (const slot of slots.values()) stopSlot(slot)
        },
    }
}
