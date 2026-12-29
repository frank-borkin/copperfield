// Transcript_Log line parsing and formatting (Requirements 23.4, 23.5, 25.3, 25.4, 4.7).
// A line becomes a Transcript_Segment or a reason category. Reasons never contain line content.

const TS_RE = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,6}))?Z$/

/** Fixed reason vocabulary for invalid lines. */
export const SEGMENT_REASONS = Object.freeze([
    'not_json',
    'not_object',
    'missing_field',
    'wrong_type',
    'end_before_start',
])

/**
 * Parse an ISO 8601 UTC instant into a comparable pair, or null when invalid.
 * @returns {{sec:number, micro:number}|null}
 */
function parseInstant(value) {
    if (typeof value !== 'string') return null
    const m = TS_RE.exec(value)
    if (!m) return null
    const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number)
    const date = new Date(0)
    date.setUTCFullYear(y, mo - 1, d)
    date.setUTCHours(h, mi, s, 0)
    if (
        date.getUTCFullYear() !== y ||
        date.getUTCMonth() !== mo - 1 ||
        date.getUTCDate() !== d ||
        date.getUTCHours() !== h ||
        date.getUTCMinutes() !== mi ||
        date.getUTCSeconds() !== s
    ) {
        return null
    }
    const micro = m[7] ? Number(m[7].padEnd(6, '0')) : 0
    return { sec: date.getTime() / 1000, micro }
}

function truncateByCodePoint(text, max) {
    if (!Number.isFinite(max) || max < 0) return text
    // A string with at most max UTF-16 units has at most max code points.
    if (text.length <= max) return text
    let out = ''
    let count = 0
    for (const ch of text) {
        if (count >= max) break
        out += ch
        count += 1
    }
    return out
}

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

/**
 * @param {Uint8Array|Buffer} bytes one line without its terminator
 * @param {{maxSegmentChars:number}} limits
 * @returns {{ ok:true, segment:object } | { ok:false, reason:string }}
 */
export function parseSegmentLine(bytes, limits) {
    try {
        let raw
        try {
            raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        } catch {
            return { ok: false, reason: 'not_json' }
        }
        let obj
        try {
            obj = JSON.parse(raw)
        } catch {
            return { ok: false, reason: 'not_json' }
        }
        if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
            return { ok: false, reason: 'not_object' }
        }
        for (const key of ['start', 'end', 'text']) {
            if (!has(obj, key)) return { ok: false, reason: 'missing_field' }
        }
        if (typeof obj.text !== 'string') return { ok: false, reason: 'wrong_type' }
        const start = parseInstant(obj.start)
        const end = parseInstant(obj.end)
        if (!start || !end) return { ok: false, reason: 'wrong_type' }

        if (has(obj, 'confidence')) {
            const c = obj.confidence
            if (typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 1) {
                return { ok: false, reason: 'wrong_type' }
            }
        }
        if (has(obj, 'speaker') && typeof obj.speaker !== 'string') return { ok: false, reason: 'wrong_type' }
        if (has(obj, 'channel') && typeof obj.channel !== 'string') return { ok: false, reason: 'wrong_type' }
        if (has(obj, 'is_playback') && typeof obj.is_playback !== 'boolean') {
            return { ok: false, reason: 'wrong_type' }
        }

        if (end.sec < start.sec || (end.sec === start.sec && end.micro < start.micro)) {
            return { ok: false, reason: 'end_before_start' }
        }

        const segment = {
            start: obj.start,
            end: obj.end,
            text: truncateByCodePoint(obj.text, limits?.maxSegmentChars),
        }
        if (has(obj, 'confidence')) segment.confidence = obj.confidence
        if (has(obj, 'speaker')) segment.speaker = obj.speaker
        if (has(obj, 'channel')) segment.channel = obj.channel
        if (has(obj, 'is_playback')) segment.is_playback = obj.is_playback
        return { ok: true, segment }
    } catch {
        return { ok: false, reason: 'not_json' }
    }
}

/** Inverse of parseSegmentLine for valid segments. Returns the line without a terminator. */
export function formatSegmentLine(segment) {
    const out = { start: segment.start, end: segment.end, text: segment.text }
    if (segment.confidence !== undefined) out.confidence = segment.confidence
    if (segment.speaker !== undefined) out.speaker = segment.speaker
    if (segment.channel !== undefined) out.channel = segment.channel
    if (segment.is_playback !== undefined) out.is_playback = segment.is_playback
    return JSON.stringify(out)
}
