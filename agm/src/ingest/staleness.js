// Transcript staleness monitor and log-retention age check
// (Requirements 15.9, 15.10, 24.10, 24.11, 24.12).
//
// Staleness: while an instance timer runs, `lastValidReadAt` is the later of the timer start and
// the last valid segment read. When `now - lastValidReadAt > stalenessSec` the monitor writes a
// `transcript_stale` row and raises one `transcript_stale` operator alert for that stale period.
// The next valid segment writes `transcript_recovered` and re-arms. Nothing else is suppressed.
//
// Retention: lists each mapped log's directory read-only, finds the oldest matching file and
// raises one `transcript_retention` alert per room when it is older than `logRetentionDays`.
// It never deletes, renames or modifies anything (only `readdir` and `stat` are used).
import path from 'node:path'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

/**
 * @param {Object} o
 * @param {number} o.stalenessSec
 * @param {number} o.logRetentionDays
 * @param {(kind: string, instance: number, detail?: string) => void} o.notifyOperator
 * @param {{write: Function}} o.decisionLog
 * @param {{current: (instance: number) => string|null}} o.sessions
 * @param {{readdir: Function, stat: Function}} o.fs         read-only file system (readOnlyFs)
 * @param {Map<number,string>|Record<number,string>} [o.logPaths]  instance -> absolute mapped log path
 * @param {number} [o.checkIntervalSec]  staleness evaluation period, default 5
 * @param {{error?: Function}} [o.logger]
 * @param {() => number} [o.clock]       epoch milliseconds
 * @param {(fn: Function, ms: number) => any} [o.setIntervalFn]
 * @param {(handle: any) => void} [o.clearIntervalFn]
 */
export function createStalenessMonitor({
    stalenessSec,
    logRetentionDays,
    notifyOperator,
    decisionLog,
    sessions,
    fs,
    logPaths = new Map(),
    checkIntervalSec = 5,
    logger = console,
    clock = Date.now,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
}) {
    if (!(stalenessSec > 0)) throw new Error('stalenessSec must be a positive number')
    if (!(logRetentionDays > 0)) throw new Error('logRetentionDays must be a positive number')
    const stalenessMs = stalenessSec * 1000
    const paths = logPaths instanceof Map ? logPaths : new Map(Object.entries(logPaths).map(([k, v]) => [Number(k), v]))

    /** @type {Map<number, {lastValidReadAt: number, stale: boolean}>} */
    const running = new Map()
    const retentionAlerted = new Set()
    let checkTimer = null
    let retentionTimer = null

    function writeRow(instance, entry) {
        const sessionId = sessions.current(instance)
        if (sessionId === null || sessionId === undefined) return
        try {
            decisionLog.write({ ...entry, sessionId, instance, ts: clock() })
        } catch (err) {
            logger.error?.('staleness monitor could not write the Decision_Log', err)
        }
    }

    /** The Instance timer started (or resumed): counting begins now and any stale state clears. */
    function timerStarted(instance) {
        running.set(instance, { lastValidReadAt: clock(), stale: false })
    }

    /** The Instance timer stopped: no staleness is evaluated for it. */
    function timerStopped(instance) {
        running.delete(instance)
    }

    /** A valid segment was read for the room (any class, including game audio). */
    function validSegment(instance) {
        const s = running.get(instance)
        if (!s) return
        s.lastValidReadAt = Math.max(s.lastValidReadAt, clock())
        if (s.stale) {
            s.stale = false
            writeRow(instance, { kind: 'transcript_recovered' })
        }
    }

    /** Evaluate every running instance once. */
    function check() {
        const now = clock()
        for (const [instance, s] of running) {
            if (s.stale) continue
            if (now - s.lastValidReadAt > stalenessMs) {
                s.stale = true
                writeRow(instance, { kind: 'transcript_stale' })
                notifyOperator('transcript_stale', instance, `no valid transcript segment for over ${stalenessSec} s`)
            }
        }
    }

    function isStale(instance) {
        return running.get(instance)?.stale === true
    }

    /** Oldest matching file's age for one mapped log, or null when none matches. */
    async function oldestAgeMs(logPath) {
        const dir = path.dirname(logPath)
        const base = path.basename(logPath)
        const names = await fs.readdir(dir)
        let oldest = null
        for (const name of names) {
            if (!name.startsWith(base)) continue
            let st
            try {
                st = await fs.stat(path.join(dir, name))
            } catch {
                continue
            }
            if (!st.isFile) continue
            const born = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs
            if (!Number.isFinite(born)) continue
            if (oldest === null || born < oldest) oldest = born
        }
        return oldest === null ? null : clock() - oldest
    }

    /** One retention pass over all mapped logs. Read-only. */
    async function checkRetention() {
        for (const [instance, logPath] of paths) {
            try {
                const age = await oldestAgeMs(logPath)
                if (age !== null && age > logRetentionDays * DAY_MS) {
                    if (!retentionAlerted.has(instance)) {
                        retentionAlerted.add(instance)
                        notifyOperator(
                            'transcript_retention',
                            instance,
                            `oldest transcript log is ${Math.floor(age / DAY_MS)} days old (limit ${logRetentionDays})`
                        )
                    }
                } else {
                    retentionAlerted.delete(instance)
                }
            } catch (err) {
                logger.error?.(`retention check failed for instance ${instance}`, err)
            }
        }
    }

    /** Begin periodic checks: staleness every `checkIntervalSec`, retention at startup and hourly. */
    function start() {
        if (checkTimer !== null) return
        checkTimer = setIntervalFn(check, checkIntervalSec * 1000)
        retentionTimer = setIntervalFn(() => void checkRetention(), HOUR_MS)
        checkTimer?.unref?.()
        retentionTimer?.unref?.()
        void checkRetention()
    }

    function stop() {
        if (checkTimer !== null) clearIntervalFn(checkTimer)
        if (retentionTimer !== null) clearIntervalFn(retentionTimer)
        checkTimer = null
        retentionTimer = null
    }

    return { timerStarted, timerStopped, validSegment, check, isStale, checkRetention, start, stop }
}
