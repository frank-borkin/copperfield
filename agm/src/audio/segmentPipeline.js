// Segment pipeline: stages 5 to 7 for every segment from either Transcriber
// (Requirements 26.1, 26.13 to 26.15, 27.7, 28.8, 15.1 to 15.3).
//
// Per segment: convert to host-clock milliseconds, order and window (decisionWindows), classify,
// reclassify adjacent lyric continuations, run the echo guard on `player` results, write the log rows,
// then redact and add to the transcript buffer. Raw text lives only in memory until the redactor has run.
// Local only: no network and no provider access.

import { classifySegment, reclassifyContinuations } from './classifier.js'

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

/**
 * @param {Object} o
 * @param {Object} o.audioCfg        game audio exclusion config (`enabled`, ...)
 * @param {Object} o.windows         playbackWindows
 * @param {Object} o.matcher         trackMatcher
 * @param {Object} [o.echo]          echo guard
 * @param {Object} o.buffer          transcriptBuffer (createTranscriptBuffer)
 * @param {Object} o.redactor        `{ redact(text) }`
 * @param {Object} [o.decisionLog]   `{ write(entry) }`
 * @param {Object} [o.decisionWindows] ordering and late handling; when absent segments are processed at once
 * @param {Object} [o.clockOffset]   `{ adjust(ms), current() }`, used for segments that still carry ISO times
 * @param {number|string} [o.instance]
 * @param {() => (string|null)} [o.sessionId]  current session id of the instance
 * @param {() => number} [o.now]
 * @param {{error?:Function}} [o.logger]
 */
export function createSegmentPipeline({
    audioCfg,
    windows,
    matcher,
    echo,
    buffer,
    redactor,
    decisionLog,
    decisionWindows,
    clockOffset,
    instance,
    sessionId = () => null,
    now = () => Date.now(),
    logger,
}) {
    let counter = 0
    let lastMatch = null
    /** Watermark before the current flush: segments from it onward belong to windows that have not closed. */
    let openFrom = -Infinity

    /** Converts parser or transcriber output into the shape the classifier reads, or null when unusable. */
    function normalise(raw) {
        if (!raw || typeof raw.text !== 'string') return null
        let startMs = raw.startMs
        let endMs = raw.endMs
        if (!finite(startMs) || !finite(endMs)) {
            // Parser output: ISO strings on the device clock.
            const s = Date.parse(raw.start)
            const e = Date.parse(raw.end)
            if (!finite(s) || !finite(e)) return null
            startMs = clockOffset ? clockOffset.adjust(s) : s
            endMs = clockOffset ? clockOffset.adjust(e) : e
        }
        if (endMs < startMs) return null
        const seg = {
            segmentId: typeof raw.segmentId === 'string' && raw.segmentId ? raw.segmentId : `seg-${++counter}`,
            startMs,
            endMs,
            text: raw.text,
        }
        if (raw.speaker !== undefined) seg.speaker = raw.speaker
        if (raw.channel !== undefined) seg.channel = raw.channel
        const playback = raw.is_playback ?? raw.isPlayback
        if (typeof playback === 'boolean') seg.is_playback = playback
        seg.clock = {
            certain: raw.lowConfidenceReason !== 'clock_uncertain' && (clockOffset ? clockOffset.current().certain : true),
            futureFlag: raw.lowConfidenceReason === 'future_timestamp',
        }
        return seg
    }

    function safeRedact(text) {
        try {
            const r = redactor.redact(text)
            return typeof r?.text === 'string' ? r.text : null
        } catch {
            return null
        }
    }

    function writeRow(entry) {
        const sid = entry.sessionId
        if (!sid || !decisionLog) return // rows need a session; there is no player data without one
        try {
            decisionLog.write({ instance, ts: now(), audioExclusion: !!audioCfg?.enabled, ...entry })
        } catch (err) {
            logger?.error?.('segment pipeline could not write the Decision_Log', err?.name ?? 'Error')
        }
    }

    function rowFor(kind, seg, sid, cls, redacted, extra = {}) {
        writeRow({
            kind,
            sessionId: sid,
            segStart: seg.startMs,
            segEnd: seg.endMs,
            reasonCategory: cls.category ?? cls.reason ?? undefined,
            trackTitle: cls.trackTitle,
            windowRef: cls.windowRef,
            transcript: redacted ?? undefined,
            ...extra,
        })
    }

    /** Writes the log row for a non-player classification. `redacted` is null when redaction failed. */
    function logClass(seg, sid, cls, redacted) {
        if (cls.class === 'excluded') {
            rowFor('segment_excluded', seg, sid, cls, redacted)
            if (cls.match?.untimed) writeRow({ kind: 'playback_untimed', sessionId: sid, segStart: seg.startMs, segEnd: seg.endMs, trackTitle: cls.trackTitle })
        } else if (cls.class === 'low_confidence') {
            rowFor('segment_low_confidence', seg, sid, cls, redacted)
        } else if (cls.class === 'echo') {
            rowFor('echo_suppressed', seg, sid, cls, redacted, { audioPath: cls.audioPath })
        }
    }

    function echoStage(seg, nowMs) {
        if (!echo) return null
        let r
        try {
            r = echo.check(seg, nowMs)
        } catch {
            return { class: 'low_confidence', reason: 'undeterminable', category: 'undeterminable' }
        }
        if (r?.result === 'echo') {
            return { class: 'echo', reason: 'repeats_audio_clue', category: 'repeats_audio_clue', audioPath: r.path }
        }
        if (r?.result === 'low') {
            return { class: 'low_confidence', reason: r.reason, category: r.reason, audioPath: r.path }
        }
        return null
    }

    function process(seg, sid) {
        const nowMs = now()
        const ctx = { audioCfg, windows, matcher, clock: seg.clock, now: nowMs, lastMatch }
        let cls = classifySegment(seg, ctx)
        if (cls.class === 'player') cls = echoStage(seg, nowMs) ?? cls

        const redacted = safeRedact(seg.text)
        // Rows first, from the redacted text; a failed redaction writes the row without any text.
        const stored = {
            segmentId: seg.segmentId,
            sessionId: sid,
            startMs: seg.startMs,
            endMs: seg.endMs,
            text: redacted ?? seg.text, // on failure the buffer redacts again, fails, drops and logs
            class: cls.class,
            reason: cls.reason ?? undefined,
            speaker: seg.speaker,
            channel: seg.channel,
        }
        if (cls.class !== 'player') logClass(seg, sid, cls, redacted)
        const added = buffer.add(stored)

        if (cls.class === 'excluded' && cls.match?.position) {
            lastMatch = { track: cls.match.track, position: cls.match.position, startMs: seg.startMs, endMs: seg.endMs }
            if (added) reclassify(seg, cls, ctx, sid)
        }
        return { class: cls.class, reason: cls.reason ?? null, stored: added }
    }

    /** Lyric continuation: earlier player segments in windows that have not closed become excluded. */
    function reclassify(seg, cls, ctx, sid) {
        const earlier = buffer
            .all()
            .filter((s) => s.class === 'player' && s.sessionId === sid && s.segmentId !== seg.segmentId && s.startMs >= openFrom)
        if (earlier.length === 0) return
        const found = reclassifyContinuations(
            { track: cls.match.track, position: cls.match.position, startMs: seg.startMs, endMs: seg.endMs },
            earlier,
            ctx
        )
        for (const { seg: old, classification } of found) {
            const updated = buffer.reclassify(old.segmentId, classification.class, classification.reason)
            if (updated) logClass(old, sid, classification, updated.text) // stored text is already redacted
        }
    }

    function late(seg, sid) {
        writeRow({ kind: 'transcript_late', sessionId: sid, segStart: seg.startMs, segEnd: seg.endMs, reasonCategory: 'window_closed' })
    }

    return {
        /**
         * Accept one segment. With `decisionWindows` it is queued in start order (or reported late) and
         * handled by the next `flush`; without it, it is processed immediately.
         * @returns {{accepted:boolean, late?:boolean, class?:string, reason?:string|null, stored?:boolean}}
         */
        submit(raw) {
            const seg = normalise(raw)
            if (!seg) return { accepted: false }
            const sid = sessionId() ?? null
            seg.sessionId = sid
            if (!decisionWindows) return { accepted: true, ...process(seg, sid) }
            const r = decisionWindows.admit({ start: seg.startMs, end: seg.endMs, seg })
            if (r.late) {
                late(seg, sid)
                return { accepted: true, late: true }
            }
            return { accepted: true }
        },
        /** Evaluate at `nowMs`: close the watermark and process queued segments in start order. */
        flush(nowMs = now()) {
            if (!decisionWindows) return []
            openFrom = decisionWindows.watermark()
            const out = []
            for (const item of decisionWindows.evaluate(nowMs)) {
                out.push(process(item.seg, item.seg.sessionId))
            }
            return out
        },
    }
}
