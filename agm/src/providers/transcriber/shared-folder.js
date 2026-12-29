import { registerProvider } from '../registry.js'
import { readOnlyFs } from '../../ingest/readOnlyFs.js'
import { readBatch, prepareSegments } from '../../ingest/lineReader.js'
import { parseSegmentLine } from '../../ingest/segmentParser.js'
import { createClockOffset } from '../../ingest/clockOffset.js'
/**
 * Transcriber provider that ingests Transcript_Logs written by Room_Devices into the
 * Shared_Transcript_Folder (Requirements 23.2, 23.3, 23.6 to 23.9, 24.9, 25.5, 25.10, 8.2, 4.6).
 *
 * - One poll loop per mapped instance, running only while `setRunning(true)` is in effect.
 *   Polls never overlap: the next poll is scheduled when the previous one has finished.
 *   The loop does not look at the Pause_Switch, because pausing stops actions only.
 * - Each segment is stamped with the `room` and instance of its mapping, never from content.
 * - Every error is caught at the poll boundary. A folder or file outage writes one
 *   `ingest_failure` row and one Operator alert, polling continues, and reading resumes
 *   from the checkpoint when the folder returns.
 * - The per-minute limit, clock adjustment and clock flags are applied before the segment is
 *   handed to `onSegment` (the segment pipeline: classify, redact, buffer).
 *
 * Options (the `sharedTranscripts` block): folder, pollIntervalSec (capped at 5),
 *   partialLineTimeoutSec, maxLineBytes, maxSegmentChars, maxBytesPerPoll,
 *   maxSegmentsPerMinute, maxFileBytes, malformedThreshold {count, periodSec},
 *   futureToleranceSec, clockSamples, writeLatencySec, maxPlausibleOffsetSec,
 *   maxTranscriptAgeSec.
 *
 * deps: checkpointStore, decisionLog, sessions, notifyOperator (required);
 *   fs (default readOnlyFs), staleness (validSegment is called per valid segment),
 *   now, setTimeout, clearTimeout, logger,
 *   sessionStartMs(instance), lastActionMs(instance).
 */
const MAX_POLL_SEC = 5
const MINUTE_MS = 60000
const CAUGHT_UP_MAX_SEGMENTS = 20
const UNAVAILABLE_CODES = new Set(['ENOENT', 'ENOTDIR', 'ESTALE', 'ENOTCONN', 'EHOSTDOWN', 'EHOSTUNREACH', 'ETIMEDOUT'])
function failureCategory(reason) {
    if (reason === 'outside_root' || reason === 'lexical') return 'outside_root'
    if (reason === 'missing') return 'folder_unavailable'
    return 'read_error'
}
export function createSharedFolderTranscriber(options = {}, deps = {}) {
    for (const k of ['checkpointStore', 'decisionLog', 'sessions', 'notifyOperator']) {
        if (!deps[k]) throw new Error(`shared-folder transcriber needs deps.${k}`)
    }
    const fs = deps.fs ?? readOnlyFs
    const now = deps.now ?? Date.now
    const setTimer = deps.setTimeout ?? setTimeout
    const clearTimer = deps.clearTimeout ?? clearTimeout
    const logger = deps.logger ?? console
    const { checkpointStore, decisionLog, sessions, notifyOperator } = deps
    const pollMs = Math.min(Math.max(Number(options.pollIntervalSec) || MAX_POLL_SEC, 0.001), MAX_POLL_SEC) * 1000
    const malformedLimit = options.malformedThreshold ?? { count: 10, periodSec: 60 }
    const maxPerMinute = options.maxSegmentsPerMinute
    const alerted = new Set()
    /** @type {Map<number, object>} */
    const loops = new Map()

    function writeRow(loop, entry) {
        const sessionId = sessions.current(loop.instanceId)
        if (sessionId === null || sessionId === undefined) return
        try {
            decisionLog.write({ ...entry, sessionId, instance: loop.instanceId, ts: now() })
        } catch (err) {
            logger.error?.('shared-folder transcriber could not write the Decision_Log', err)
        }
    }

    function reportFailure(loop, category) {
        if (loop.outage) return
        loop.outage = true
        writeRow(loop, { kind: 'ingest_failure', reasonCategory: category, sourceLog: loop.mapping.log })
        try {
            notifyOperator('ingest_failure', loop.instanceId, category)
        } catch (err) {
            logger.error?.('shared-folder transcriber could not notify the Operator', err)
        }
    }

    function noteMalformed(loop, items, nowMs) {
        const periodMs = malformedLimit.periodSec * 1000
        for (const m of items) {
            writeRow(loop, {
                kind: 'transcript_malformed',
                reasonCategory: m.reason,
                sourceLog: loop.mapping.log,
                lineOffset: m.offset,
            })
            loop.malformedTimes.push(nowMs)
        }
        while (loop.malformedTimes.length > 0 && nowMs - loop.malformedTimes[0] > periodMs) loop.malformedTimes.shift()
        const over = loop.malformedTimes.length > malformedLimit.count
        if (over && !loop.malformedAlerted) {
            loop.malformedAlerted = true
            notifyOperator('transcript_malformed', loop.instanceId, `more than ${malformedLimit.count} malformed lines in ${malformedLimit.periodSec} s`)
        } else if (!over) {
            loop.malformedAlerted = false
        }
    }

    /** Applies the per-instance sliding one-minute limit. Returns the segments kept. */
    function limitRate(loop, segments, nowMs) {
        if (!Number.isFinite(maxPerMinute)) return segments
        while (loop.accepted.length > 0 && nowMs - loop.accepted[0] >= MINUTE_MS) loop.accepted.shift()
        const kept = []
        for (const seg of segments) {
            if (loop.accepted.length >= maxPerMinute) {
                if (loop.lastRateRowAt === null || nowMs - loop.lastRateRowAt >= MINUTE_MS) {
                    loop.lastRateRowAt = nowMs
                    writeRow(loop, { kind: 'ingest_failure', reasonCategory: 'rate_limited', sourceLog: loop.mapping.log })
                }
                continue
            }
            loop.accepted.push(nowMs)
            kept.push(seg)
        }
        return kept
    }

    function flagClock(loop, seg, nowMs) {
        const { certain } = loop.clock.current()
        const futureMs = (options.futureToleranceSec ?? 0) * 1000
        if (seg.endMs > nowMs + futureMs) {
            seg.lowConfidence = true
            seg.lowConfidenceReason = 'future_timestamp'
            writeRow(loop, {
                kind: 'transcript_clock',
                reasonCategory: 'future_timestamp',
                sourceLog: loop.mapping.log,
                segStart: seg.startMs,
                segEnd: seg.endMs,
            })
        } else if (!certain) {
            seg.lowConfidence = true
            seg.lowConfidenceReason = 'clock_uncertain'
        }
        if (!certain) {
            if (!loop.uncertainLogged) {
                loop.uncertainLogged = true
                writeRow(loop, { kind: 'transcript_clock', reasonCategory: 'offset_uncertain', sourceLog: loop.mapping.log })
            }
        } else {
            loop.uncertainLogged = false
        }
    }

    async function pollBody(loop) {
        const nowMs = now()
        const { mapping, instanceId } = loop
        const instance = String(instanceId)
        const rel = mapping.log
        const logKey = `${instance}:${rel}`
        const loaded = checkpointStore.load(logKey)
        const batch = await readBatch({
            fs,
            cfg: {
                root: options.folder,
                rel,
                instance,
                rotatedGlob: mapping.rotatedGlob,
                maxBytesPerPoll: options.maxBytesPerPoll,
                maxLineBytes: options.maxLineBytes,
                maxFileBytes: options.maxFileBytes,
                partialLineTimeoutSec: options.partialLineTimeoutSec,
                alerted,
            },
            cp: loaded.cp,
            nowMs,
        })
        if (batch.failure) {
            reportFailure(loop, failureCategory(batch.failure))
            return
        }
        loop.outage = false
        for (const a of batch.alerts) notifyOperator(a.type, instanceId, rel)
        if (loaded.state === 'unreadable' && !loop.unreadableLogged) {
            loop.unreadableLogged = true
            writeRow(loop, { kind: 'ingest_failure', reasonCategory: 'checkpoint_unreadable', sourceLog: rel })
        }

        const malformed = [...batch.malformed]
        const parsed = []
        for (const line of batch.lines) {
            const res = parseSegmentLine(line.bytes, { maxSegmentChars: options.maxSegmentChars })
            if (res.ok) parsed.push({ segment: res.segment })
            else malformed.push({ offset: line.offset, reason: res.reason })
        }
        noteMalformed(loop, malformed, nowMs)

        if (parsed.length > 0) {
            for (let i = 0; i < parsed.length; i++) deps.staleness?.validSegment?.(instanceId)
            const caughtUp =
                !batch.lines.some((l) => l.previous) &&
                parsed.length <= CAUGHT_UP_MAX_SEGMENTS &&
                batch.lines.reduce((n, l) => n + l.bytes.length + 1, 0) < options.maxBytesPerPoll
            if (caughtUp) {
                const newest = Math.max(...parsed.map((p) => Date.parse(p.segment.end)))
                loop.clock.sample(newest, nowMs)
            }
        }

        const startMs = deps.sessionStartMs?.(instanceId) ?? loop.runStartedAt
        const prepared = prepareSegments({
            parsed,
            room: mapping.room,
            instance,
            logKey,
            seen: (k, id) => checkpointStore.seen(k, id),
            adjust: (ms) => loop.clock.adjust(ms),
            sessionStartMs: startMs,
            recovering: loaded.state !== 'ok',
            lastActionMs: deps.lastActionMs?.(instanceId) ?? null,
            maxAgeMs: (options.maxTranscriptAgeSec ?? Infinity) * 1000,
            nowMs,
            sessionId: sessions.current(instanceId),
        })
        const kept = limitRate(loop, prepared.segments, nowMs)
        for (const s of kept) {
            const seg = {
                segmentId: s.segmentId,
                instance: instanceId,
                room: mapping.room,
                text: s.text,
                startMs: s.startMs,
                endMs: s.endMs,
                source: 'shared-folder',
            }
            if (s.confidence !== undefined) seg.confidence = s.confidence
            if (s.speaker !== undefined) seg.speaker = s.speaker
            if (s.channel !== undefined) seg.channel = s.channel
            if (s.is_playback !== undefined) seg.isPlayback = s.is_playback
            if (s.history) seg.history = true
            flagClock(loop, seg, nowMs)
            try {
                loop.onSegment?.(seg)
            } catch (err) {
                logger.error?.('shared-folder segment handler failed', err?.name ?? 'Error')
            }
        }
        // The checkpoint is stored after the batch has been handed over (Requirement 24.13).
        const cp = { ...batch.cp, malformedCount: (batch.cp.malformedCount ?? 0) + (malformed.length - batch.malformed.length) }
        checkpointStore.commit(cp, prepared.seenRows)
        loop.unreadableLogged = false
    }

    /** One poll. Never throws; a call during a poll returns that poll's promise instead of starting another. */
    async function poll(loop) {
        if (loop.inflight) return loop.inflight
        if (!loop.running || !loop.active) return
        loop.inflight = (async () => {
            try {
                await pollBody(loop)
            } catch (err) {
                reportFailure(loop, UNAVAILABLE_CODES.has(err?.code) ? 'folder_unavailable' : 'read_error')
            } finally {
                loop.inflight = null
            }
        })()
        return loop.inflight
    }

    function schedule(loop) {
        if (loop.timer || !loop.running || !loop.active) return
        loop.timer = setTimer(async () => {
            loop.timer = null
            await poll(loop)
            schedule(loop)
        }, pollMs)
    }

    function halt(loop) {
        loop.running = false
        if (loop.timer) {
            clearTimer(loop.timer)
            loop.timer = null
        }
    }

    function begin(loop) {
        if (loop.running) return
        loop.running = true
        loop.runStartedAt = now()
        void poll(loop).then(() => schedule(loop))
    }

    return {
        /** Arm one instance. Polling begins once `setRunning(true)` is called for it. */
        async start(instanceCfg, handler) {
            const mapping = instanceCfg?.transcript
            if (!mapping) throw new Error('shared-folder transcriber needs an instance transcript mapping')
            const id = instanceCfg.instanceId
            const existing = loops.get(id)
            if (existing) halt(existing)
            const loop = {
                instanceId: id,
                mapping,
                onSegment: handler,
                active: true,
                running: false,
                inflight: null,
                timer: null,
                outage: false,
                runStartedAt: now(),
                accepted: [],
                lastRateRowAt: null,
                malformedTimes: [],
                malformedAlerted: false,
                uncertainLogged: false,
                unreadableLogged: false,
                // The caller may share one Clock_Offset with the segment pipeline (deps.clockOffset).
                clock: deps.clockOffset ?? createClockOffset({
                    fixedSec: mapping.clockOffsetSec,
                    samples: options.clockSamples ?? 5,
                    writeLatencySec: options.writeLatencySec ?? 0,
                    maxPlausibleOffsetSec: options.maxPlausibleOffsetSec ?? 3600,
                }),
            }
            loops.set(id, loop)
        },
        /** Follow the instance timer: poll while true, stop otherwise. Without an id, applies to every instance. */
        setRunning(value, instanceId) {
            const targets = instanceId === undefined ? [...loops.values()] : [loops.get(instanceId)].filter(Boolean)
            for (const loop of targets) {
                if (value === true) begin(loop)
                else halt(loop)
            }
        },
        isRunning(instanceId) {
            return loops.get(instanceId)?.running === true
        },
        /** Run one poll for an instance now (used by tests and for an immediate catch-up). */
        pollNow(instanceId) {
            const loop = loops.get(instanceId)
            return loop ? poll(loop) : Promise.resolve()
        },
        async stop() {
            for (const loop of loops.values()) {
                halt(loop)
                loop.active = false
                loop.onSegment = null
            }
            loops.clear()
        },
    }
}
registerProvider('transcriber', 'shared-folder', {
    locality: 'local',
    create: (options, deps) => createSharedFolderTranscriber(options, deps),
})
