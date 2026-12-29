import { spawn as nodeSpawn } from 'node:child_process'
import { registerProvider } from '../registry.js'

/**
 * Local Transcriber around a whisper.cpp binary run as a child process.
 *
 * - The process is started through `spawn` with an argument array and no shell.
 * - It runs only while the instance timer is running: call `setRunning(true)`
 *   when the mirrored state becomes `running`, and `setRunning(false)` otherwise.
 * - Each text segment is tagged with the instance number and an epoch-ms
 *   timestamp and handed to `onSegment`. The provider keeps no copy of the text.
 * - On failure it logs a `transcriber_failure` entry (error name and exit code
 *   only, never text) and restarts with exponential backoff. The engine keeps
 *   working from frames meanwhile.
 *
 * Options:
 *   binary      path of the whisper.cpp executable (default 'whisper-cli')
 *   model       model name or path, substituted for `{model}`
 *   args        argument template; `{model}`, `{audioUrl}` and `{instance}` are
 *               substituted. Default: ['-m', '{model}', '-f', '{audioUrl}']
 *   backoffMs   initial restart delay (default 1000)
 *   maxBackoffMs  restart delay cap (default 30000)
 *
 * deps (all optional, for tests): spawn, now, setTimeout, clearTimeout, log
 *   ({ write(entry) }), clockOffsetMs.
 */

const LINE_RE =
    /^\s*\[(\d+):(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(\d+):(\d{2}):(\d{2})[.,](\d{3})\]\s*(.*?)\s*$/

function toMs(h, m, s, ms) {
    return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms)
}

/**
 * Parse one whisper.cpp stdout line.
 * @param {string} line
 * @returns {{startOffsetMs:number, endOffsetMs:number, text:string}|null}
 */
export function parseWhisperLine(line) {
    const m = LINE_RE.exec(line)
    if (!m) return null
    const text = m[9]
    if (text === '' || /^\[BLANK_AUDIO\]$/i.test(text)) return null
    return {
        startOffsetMs: toMs(m[1], m[2], m[3], m[4]),
        endOffsetMs: toMs(m[5], m[6], m[7], m[8]),
        text,
    }
}

export function createWhisperLocalTranscriber(options = {}, deps = {}) {
    const spawn = deps.spawn ?? nodeSpawn
    const now = deps.now ?? Date.now
    const setTimer = deps.setTimeout ?? setTimeout
    const clearTimer = deps.clearTimeout ?? clearTimeout
    const binary = options.binary ?? 'whisper-cli'
    const argTemplate = options.args ?? ['-m', '{model}', '-f', '{audioUrl}']
    const baseBackoff = options.backoffMs ?? 1000
    const maxBackoff = options.maxBackoffMs ?? 30000

    let cfg = null
    let onSegment = null
    let armed = false
    let running = false
    let child = null
    let restartTimer = null
    let backoff = baseBackoff
    let seq = 0

    function logFailure(reason, extra = {}) {
        try {
            deps.log?.write({
                kind: 'transcriber_failure',
                instance: cfg?.instanceId,
                reason,
                ...extra,
            })
        } catch {
            // A failing log port must not break transcription.
        }
    }

    function buildArgs() {
        const values = {
            '{model}': String(options.model ?? ''),
            '{audioUrl}': String(cfg.audioUrl ?? cfg.rtspUrl ?? ''),
            '{instance}': String(cfg.instanceId),
        }
        return argTemplate.map((a) => {
            let out = String(a)
            for (const [k, v] of Object.entries(values)) out = out.split(k).join(v)
            return out
        })
    }

    function emit(parsed, startedAtMs) {
        const offset = deps.clockOffsetMs ?? 0
        seq += 1
        backoff = baseBackoff
        try {
            onSegment({
                segmentId: `${cfg.instanceId}-${startedAtMs}-${seq}`,
                instance: cfg.instanceId,
                text: parsed.text,
                startMs: startedAtMs + parsed.startOffsetMs + offset,
                endMs: startedAtMs + parsed.endOffsetMs + offset,
                source: 'whisper-local',
            })
        } catch (err) {
            logFailure('segment_handler_error', { error: err?.name ?? 'Error' })
        }
    }

    function launch() {
        if (child || !armed || !running) return
        const startedAtMs = now()
        let proc
        try {
            proc = spawn(binary, buildArgs(), { stdio: ['ignore', 'pipe', 'ignore'] })
        } catch (err) {
            logFailure('spawn_failed', { error: err?.name ?? 'Error' })
            scheduleRestart()
            return
        }
        child = proc
        let buf = ''
        proc.stdout?.on('data', (chunk) => {
            buf += chunk.toString('utf8')
            let nl
            while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl)
                buf = buf.slice(nl + 1)
                const parsed = parseWhisperLine(line)
                if (parsed) emit(parsed, startedAtMs)
            }
        })
        let handled = false
        const onEnd = (reason, extra) => {
            if (handled) return
            handled = true
            if (child === proc) child = null
            if (armed && running) {
                logFailure(reason, extra)
                scheduleRestart()
            }
        }
        proc.on('error', (err) => onEnd('process_error', { error: err?.name ?? 'Error' }))
        proc.on('exit', (code, signal) => onEnd('process_exit', { code, signal }))
    }

    function scheduleRestart() {
        if (restartTimer || !armed || !running) return
        const delay = backoff
        backoff = Math.min(backoff * 2, maxBackoff)
        restartTimer = setTimer(() => {
            restartTimer = null
            launch()
        }, delay)
    }

    function halt() {
        if (restartTimer) {
            clearTimer(restartTimer)
            restartTimer = null
        }
        const proc = child
        child = null
        if (proc) {
            try {
                proc.kill('SIGTERM')
            } catch {
                // Already gone.
            }
        }
    }

    return {
        /** Arm the provider. The process starts only once `setRunning(true)` is called. */
        async start(instanceCfg, handler) {
            cfg = instanceCfg
            onSegment = handler
            armed = true
            backoff = baseBackoff
            launch()
        },
        /** Follow the instance timer: run while true, stop otherwise. */
        setRunning(value) {
            running = value === true
            if (running) launch()
            else halt()
        },
        get running() {
            return child !== null
        },
        async stop() {
            armed = false
            running = false
            halt()
            onSegment = null
        },
    }
}

registerProvider('transcriber', 'whisper-local', {
    locality: 'local',
    create: (options, deps) => createWhisperLocalTranscriber(options, deps),
})
