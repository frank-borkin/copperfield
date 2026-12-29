/**
 * Gesture lifecycle controller (Requirements 3.7, 8.7, 22.9, 33.1 to 33.6).
 *
 * Decides per instance whether the gesture Frame source and pose worker run, and starts or stops
 * them when the answer changes. It re-evaluates on every `status` (`setState`), on every camera
 * health change of the 5 s sampler, on a config reload and on its own timers. It writes only
 * `gesture_state` rows (a category, no content) through the injected `log` port. It never touches
 * the voice route, and a paused instance keeps its pipeline running (the pause is handled by the
 * router gate, Requirement 8.7).
 */
export const RETRY_MS = 10_000

/**
 * @param {{switchOn: boolean, instanceEnabled: boolean, refused: boolean, hasCameraUrl: boolean,
 *   serverState: string|null, cameraAvailable: boolean}} p
 */
export function shouldRun({ switchOn, instanceEnabled, refused, hasCameraUrl, serverState, cameraAvailable }) {
    return Boolean(
        switchOn && instanceEnabled && !refused && hasCameraUrl && serverState === 'running' && cameraAvailable,
    )
}

/**
 * @param {Object} opts
 * @param {number[]} opts.instances instance ids to manage
 * @param {(instance: number) => {switchOn: boolean, instanceEnabled: boolean, refused?: boolean,
 *   rtspUrl?: string|null, gesture: object}} opts.getConfig read on every evaluation, so a reload takes effect
 *   `gesture` holds frameRate, frameWidth, sourceTimeoutSec, poseEstimator and the detection settings
 * @param {{onHealth: Function, health: Function}|null} [opts.sampler] the 5 s sampler, or null when there is none
 * @param {(instance: number, cfg: object) => {load: Function, countGesture: Function, close: Function}} opts.createWorker
 * @param {(instance: number, cfg: object, onFrame: Function) => {start: Function, stop: Function}} opts.createSource
 * @param {(instance: number, reasonCategory: string) => void} opts.log gesture_state rows
 * @param {(instance: number, sample: {detected: number, atHead: number, arrivedMs: number}) => void} [opts.onSample]
 * @param {(instance: number) => (string|number|null)} [opts.sessionId]
 * @param {() => number} [opts.clock]
 * @param {(fn: Function, ms: number) => any} [opts.setTimer]
 * @param {(h: any) => void} [opts.clearTimer]
 * @param {number} [opts.retryMs]
 * @param {{error?: Function}} [opts.logger]
 */
export function createGestureController({
    instances,
    getConfig,
    sampler = null,
    createWorker,
    createSource,
    log,
    onSample = () => {},
    sessionId = null,
    clock = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    retryMs = RETRY_MS,
    logger = console,
}) {
    const slots = new Map()
    for (const instance of instances) {
        slots.set(instance, {
            serverState: null,
            token: 0,
            starting: false,
            pipeline: null, // { source, worker }
            signature: null,
            lost: false, // stopped for camera loss, waiting for the first frame to log `restarted`
            timedOut: false, // no-sampler mode: no frame for sourceTimeoutSec
            loadFailedLogged: false,
            lastFrameMs: 0,
            watchdog: null,
            retry: null,
            runCounter: 0,
            noUrlKey: undefined,
        })
    }
    let disposed = false
    let unsubscribe = null

    function safeLog(instance, category) {
        try {
            log(instance, category)
        } catch (err) {
            logger.error?.('gesture_state log failed', err)
        }
    }

    function samplerAvailable(instance) {
        if (!sampler) return null
        const h = sampler.health(instance)
        return h === null || h === undefined ? null : h !== 'camera_unavailable'
    }

    function cameraAvailable(instance, slot) {
        const fromSampler = samplerAvailable(instance)
        return fromSampler === null ? !slot.timedOut : fromSampler
    }

    function inputs(instance, slot) {
        const cfg = getConfig(instance) ?? {}
        return {
            cfg,
            p: {
                switchOn: Boolean(cfg.switchOn),
                instanceEnabled: Boolean(cfg.instanceEnabled),
                refused: Boolean(cfg.refused),
                hasCameraUrl: typeof cfg.rtspUrl === 'string' && cfg.rtspUrl.length > 0,
                serverState: slot.serverState,
                cameraAvailable: cameraAvailable(instance, slot),
            },
        }
    }

    function clearTimers(slot) {
        if (slot.watchdog !== null) clearTimer(slot.watchdog)
        if (slot.retry !== null) clearTimer(slot.retry)
        slot.watchdog = null
        slot.retry = null
    }

    function stopPipeline(_instance, slot) {
        slot.token += 1
        slot.starting = false
        const pl = slot.pipeline
        slot.pipeline = null
        slot.signature = null
        if (slot.watchdog !== null) clearTimer(slot.watchdog)
        slot.watchdog = null
        if (pl) {
            try {
                pl.source.stop()
            } catch (err) {
                logger.error?.('gesture source stop failed', err)
            }
            Promise.resolve()
                .then(() => pl.worker.close())
                .catch((err) => logger.error?.('gesture worker close failed', err))
        }
    }

    function armWatchdog(instance, slot, timeoutMs) {
        if (sampler && samplerAvailable(instance) !== null) return
        if (slot.watchdog !== null) clearTimer(slot.watchdog)
        slot.watchdog = setTimer(() => {
            slot.watchdog = null
            if (!slot.pipeline) return
            const idle = clock() - slot.lastFrameMs
            if (idle >= timeoutMs) {
                slot.timedOut = true
                evaluate(instance)
            } else {
                armWatchdog(instance, slot, timeoutMs)
            }
        }, Math.max(1, timeoutMs - (clock() - slot.lastFrameMs)))
    }

    function onFrameFor(instance, slot, token, worker, cfg) {
        return async (frame) => {
            if (token !== slot.token) return
            slot.lastFrameMs = clock()
            if (slot.lost) {
                slot.lost = false
                safeLog(instance, 'restarted')
            }
            try {
                const result = await worker.countGesture(frame, cfg.gesture)
                if (token !== slot.token) return
                onSample(instance, { detected: result.detected, atHead: result.atHead, arrivedMs: frame.arrivedMs })
            } catch (err) {
                logger.error?.('gesture frame failed', err)
            }
        }
    }

    async function startPipeline(instance, slot, cfg, signature) {
        const token = ++slot.token
        slot.starting = true
        let worker = null
        try {
            worker = createWorker(instance, cfg)
            await worker.load()
        } catch {
            if (worker) Promise.resolve().then(() => worker.close()).catch(() => {})
            if (token !== slot.token) return
            slot.starting = false
            if (!slot.loadFailedLogged) {
                slot.loadFailedLogged = true
                safeLog(instance, 'pose_load_failed')
            }
            scheduleRetry(instance, slot)
            return
        }
        if (token !== slot.token) {
            Promise.resolve().then(() => worker.close()).catch(() => {})
            return
        }
        slot.loadFailedLogged = false
        const source = createSource(instance, cfg, onFrameFor(instance, slot, token, worker, cfg))
        slot.pipeline = { source, worker }
        slot.signature = signature
        slot.starting = false
        slot.lastFrameMs = clock()
        source.start()
        if (!slot.lost) safeLog(instance, 'started')
        armWatchdog(instance, slot, (cfg.gesture?.sourceTimeoutSec ?? 30) * 1000)
    }

    function scheduleRetry(instance, slot) {
        if (disposed || slot.retry !== null) return
        slot.retry = setTimer(() => {
            slot.retry = null
            slot.timedOut = false
            evaluate(instance)
        }, retryMs)
    }

    function noUrlOnce(instance, slot) {
        const key = sessionId ? sessionId(instance) : slot.runCounter
        if (slot.noUrlKey === key) return
        slot.noUrlKey = key
        safeLog(instance, 'no_camera_url')
    }

    function evaluate(instance) {
        const slot = slots.get(instance)
        if (!slot || disposed) return
        const { cfg, p } = inputs(instance, slot)
        const want = shouldRun(p)
        const signature = JSON.stringify([cfg.rtspUrl, cfg.gesture])
        const active = slot.pipeline !== null || slot.starting

        if (p.switchOn && p.instanceEnabled && !p.refused && !p.hasCameraUrl && p.serverState === 'running') {
            noUrlOnce(instance, slot)
        }

        if (want) {
            if (slot.pipeline && slot.signature !== signature) {
                stopPipeline(instance, slot) // config reload changed the pipeline settings
                void startPipeline(instance, slot, cfg, signature)
            } else if (!active) {
                if (slot.retry !== null) {
                    clearTimer(slot.retry)
                    slot.retry = null
                }
                void startPipeline(instance, slot, cfg, signature)
            }
            return
        }

        if (active) {
            const onlyCamera = !p.cameraAvailable && shouldRun({ ...p, cameraAvailable: true })
            if (onlyCamera && !slot.lost) {
                slot.lost = true
                safeLog(instance, 'camera_lost')
            }
            stopPipeline(instance, slot)
        }
        if (p.serverState !== 'running' || !p.switchOn || !p.instanceEnabled || p.refused || !p.hasCameraUrl) {
            // Not running for a reason other than the camera: the next run starts clean.
            slot.lost = slot.lost && p.serverState === 'running' && p.switchOn && p.instanceEnabled && !p.refused
            if (slot.retry !== null) clearTimer(slot.retry)
            slot.retry = null
            return
        }
        // Everything allows a run except the camera or a failed start: retry every retryMs.
        scheduleRetry(instance, slot)
    }

    if (sampler) {
        unsubscribe = sampler.onHealth((instance) => evaluate(instance))
    }

    return {
        /** Feed the mirrored server state (`status`). */
        setState(instance, state) {
            const slot = slots.get(instance)
            if (!slot) return
            if (slot.serverState !== 'running' && state === 'running') {
                slot.runCounter += 1
                slot.timedOut = false
            }
            slot.serverState = state
            evaluate(instance)
        },
        /** Re-read the configuration for every instance (config reload). */
        reload() {
            for (const instance of slots.keys()) evaluate(instance)
        },
        isRunning(instance) {
            return slots.get(instance)?.pipeline != null
        },
        stop() {
            disposed = true
            if (unsubscribe) unsubscribe()
            for (const [instance, slot] of slots) {
                clearTimers(slot)
                stopPipeline(instance, slot)
            }
        },
    }
}
