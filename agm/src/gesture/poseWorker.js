import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { handAtHead } from './headTouch.js'

/**
 * Pose worker (Requirements 29.2, 29.3, 29.4, 29.5, 19.6).
 *
 * The Pose_Estimator runs in a `worker_threads` Worker so inference does not block the event
 * loop. Two calls are exposed: `countGesture(frame, cfg)` returns `{ detected, atHead }` and
 * `personBoxes(frame)` returns boxes only. Keypoints never leave the worker. Each frame and its
 * keypoints are released when a call returns. A load failure rejects the call with an error whose
 * `code` is `pose_load_failed`.
 *
 * This file is both the caller API (main thread) and the worker entry (worker thread).
 */

const WORKER_MARK = 'agmPoseWorker'

export const POSE_LOAD_FAILED = 'pose_load_failed'

function loadError(cause) {
    const err = new Error(`pose estimator failed to load: ${cause?.message ?? String(cause)}`)
    err.code = POSE_LOAD_FAILED
    return err
}

/** Box of a person: the estimator's box, else the extent of its keypoints, else null. */
function boxOf(person) {
    const b = person?.box
    if (b && [b.x, b.y, b.w, b.h].every(Number.isFinite)) return { x: b.x, y: b.y, w: b.w, h: b.h }
    const pts = Object.values(person?.keypoints ?? {}).filter((k) => k && Number.isFinite(k.x) && Number.isFinite(k.y))
    if (pts.length === 0) return null
    const xs = pts.map((k) => k.x)
    const ys = pts.map((k) => k.y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

/**
 * The in-thread logic around an estimator. Used inside the worker, and directly in tests.
 * @param {import('../providers/index.js').PoseEstimator} estimator
 */
export function createPoseCore(estimator) {
    let loading = null
    function ensureLoaded() {
        loading ??= Promise.resolve()
            .then(() => estimator.load())
            .catch((err) => {
                throw loadError(err)
            })
        return loading
    }
    return {
        load: ensureLoaded,
        async countGesture(frame, cfg) {
            await ensureLoaded()
            let persons = await estimator.detect(frame)
            try {
                let atHead = 0
                for (const p of persons) if (handAtHead(p, cfg)) atHead += 1
                return { detected: persons.length, atHead }
            } finally {
                persons = null
                frame = null
            }
        },
        async personBoxes(frame) {
            await ensureLoaded()
            let persons = await estimator.detect(frame)
            try {
                return persons.map(boxOf).filter((b) => b !== null)
            } finally {
                persons = null
                frame = null
            }
        },
        close: () => estimator.close(),
    }
}

// ---- worker thread side ----------------------------------------------------------------------

async function runWorker() {
    const { createProvider } = await import('../providers/index.js')
    let core = null
    let initError = null
    try {
        core = createPoseCore(createProvider('pose', workerData.poseEstimator))
    } catch (err) {
        initError = loadError(err)
    }
    parentPort.on('message', async (msg) => {
        const { id, op } = msg
        try {
            if (initError) throw initError
            let result
            if (op === 'load') {
                await core.load()
                result = null
            } else if (op === 'close') {
                await core.close()
                result = null
            } else {
                const frame = { ...msg.frame, jpeg: Buffer.from(msg.frame.jpeg) }
                result = op === 'countGesture' ? await core.countGesture(frame, msg.cfg) : await core.personBoxes(frame)
            }
            parentPort.postMessage({ id, ok: true, result })
        } catch (err) {
            parentPort.postMessage({ id, ok: false, error: { message: err?.message ?? String(err), code: err?.code } })
        }
    })
}

if (!isMainThread && workerData?.[WORKER_MARK]) await runWorker()

// ---- caller side -----------------------------------------------------------------------------

/**
 * @param {Object} opts
 * @param {{kind: string, options?: object}} opts.poseEstimator provider spec, built inside the worker
 * @param {() => {postMessage: Function, on: Function, terminate: Function}} [opts.workerFactory] test seam
 */
export function createPoseWorker({ poseEstimator, workerFactory } = {}) {
    if (!poseEstimator?.kind) throw new Error('poseEstimator.kind is required')
    const make =
        workerFactory ??
        (() => new Worker(new URL(import.meta.url), { workerData: { [WORKER_MARK]: true, poseEstimator } }))

    let worker = null
    let nextId = 1
    const pending = new Map()
    let closed = false

    function failAll(err) {
        for (const { reject } of pending.values()) reject(err)
        pending.clear()
    }

    function ensureWorker() {
        if (closed) throw new Error('pose worker is closed')
        if (worker) return worker
        const w = make()
        worker = w
        w.on('message', (m) => {
            const p = pending.get(m.id)
            if (!p) return
            pending.delete(m.id)
            if (m.ok) p.resolve(m.result)
            else {
                const err = new Error(m.error.message)
                if (m.error.code) err.code = m.error.code
                p.reject(err)
            }
        })
        const onGone = (err) => {
            if (worker === w) worker = null
            failAll(err instanceof Error ? err : new Error('pose worker exited'))
        }
        w.on('error', onGone)
        w.on('exit', () => onGone(null))
        return w
    }

    function call(op, extra = {}, transfer = []) {
        return new Promise((resolve, reject) => {
            let w
            try {
                w = ensureWorker()
            } catch (err) {
                reject(err)
                return
            }
            const id = nextId++
            pending.set(id, { resolve, reject })
            w.postMessage({ id, op, ...extra }, transfer)
        })
    }

    /** Copy the JPEG into its own ArrayBuffer and transfer it, so the worker owns the only copy. */
    function packFrame(frame) {
        const copy = new Uint8Array(frame.jpeg.byteLength)
        copy.set(frame.jpeg)
        return { frame: { width: frame.width, height: frame.height, jpeg: copy }, transfer: [copy.buffer] }
    }

    return {
        /** Start the worker and load the estimator. Rejects with `code: 'pose_load_failed'`. */
        load: () => call('load'),
        countGesture(frame, cfg) {
            const { frame: f, transfer } = packFrame(frame)
            return call('countGesture', { frame: f, cfg }, transfer)
        },
        personBoxes(frame) {
            const { frame: f, transfer } = packFrame(frame)
            return call('personBoxes', { frame: f }, transfer)
        },
        async close() {
            if (closed) return
            const w = worker
            if (w) {
                try {
                    await call('close')
                } catch {
                    // closing a failed worker is not an error
                }
            }
            closed = true
            worker = null
            failAll(new Error('pose worker is closed'))
            if (w) await w.terminate()
        },
    }
}
