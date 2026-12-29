// Segment classifier (Requirements 26.1 to 26.3, 26.9 to 26.12, 26.16, 26.17, 27.5, 27.6, 27.8).
// Pure: no I/O. Returns exactly one class for every input.
/**
 * @typedef {{ class:'player'|'excluded'|'low_confidence', reason:string|null, category?:string,
 *             windowRef?:object, trackTitle?:string,
 *             match?:{track:object, position?:object, similarity:number, continuation:boolean, untimed:boolean} }} Classification
 */
const finite = (v) => typeof v === 'number' && Number.isFinite(v)
/** Host-clock span of a segment in ms. Reads `startMs`/`endMs`, falling back to numeric `start`/`end`. */
const spanOf = (seg) => {
    const s = finite(seg?.startMs) ? seg.startMs : seg?.start
    const e = finite(seg?.endMs) ? seg.endMs : seg?.end
    return [finite(s) ? s : NaN, finite(e) ? e : NaN]
}
/** Runs a source, mapping any exception to a `low` verdict (Requirement 26.17). */
function guarded(fn) {
    try {
        return fn()
    } catch {
        return { verdict: 'low', category: 'undeterminable' }
    }
}
function tagVerdict(seg, cfg) {
    const channels = Array.isArray(cfg?.playbackChannels) ? cfg.playbackChannels : []
    if (seg?.is_playback === true) return { verdict: 'game', category: 'device_tag' }
    if (typeof seg?.channel === 'string' && channels.includes(seg.channel)) {
        return { verdict: 'game', category: 'device_tag' }
    }
    if (seg?.is_playback === false) return { verdict: 'player' }
    return { verdict: 'none' }
}
function windowVerdict(seg, ctx) {
    const clock = ctx?.clock ?? {}
    if (clock.certain === false || clock.futureFlag) return { verdict: 'low', category: 'clock_uncertain' }
    const [s, e] = spanOf(seg)
    if (!finite(s) || !finite(e)) return { verdict: 'low', category: 'undeterminable' }
    const { fraction, window } = ctx.windows.overlap(s, e)
    const min = ctx.audioCfg?.minOverlapFraction
    if (fraction > 0 && fraction >= min) {
        return { verdict: 'game', category: 'playback_window', windowRef: window ?? undefined }
    }
    if (fraction > 0) return { verdict: 'low', category: 'partial_overlap', windowRef: window ?? undefined }
    return { verdict: 'none' }
}
function matchVerdict(seg, ctx) {
    const text = typeof seg?.text === 'string' ? seg.text : ''
    const m = ctx.matcher.match(text)
    if (m.verdict === 'game') return { verdict: 'game', category: 'track_match', m, continuation: false }
    // Adjacent segments continuing the last matched lyrics use the lower threshold (Requirement 27.6).
    const last = ctx.lastMatch
    if (last?.track && last.position) {
        const [s, e] = spanOf(seg)
        let gapSec
        let direction = 'either'
        if (finite(s) && finite(last.startMs) && finite(last.endMs)) {
            if (s >= last.endMs) { gapSec = (s - last.endMs) / 1000; direction = 'after' }
            else if (finite(e) && e <= last.startMs) { gapSec = (last.startMs - e) / 1000; direction = 'before' }
            else gapSec = 0
        }
        const c = ctx.matcher.continues(text, { track: last.track, position: last.position, direction, gapSec })
        if (c.verdict === 'game') return { verdict: 'game', category: 'track_match', m: c, continuation: true }
    }
    if (m.verdict === 'low') return { verdict: 'low', category: 'partial_track_match', m, continuation: false }
    return { verdict: 'none' }
}
/**
 * @param {object} seg  segment with host-clock `startMs`/`endMs`, `text`, optional `channel`, `is_playback`
 * @param {{ audioCfg:object, windows:object, matcher:object, clock?:{certain?:boolean,futureFlag?:boolean},
 *           now?:number, lastMatch?:{track:object|string, position:object, startMs:number, endMs:number} }} ctx
 * @returns {Classification}
 */
export function classifySegment(seg, ctx) {
    if (!ctx?.audioCfg?.enabled) return { class: 'player', reason: null }
    const sources = [
        ['tag', guarded(() => tagVerdict(seg, ctx.audioCfg))],
        ['match', guarded(() => matchVerdict(seg, ctx))],
        ['window', guarded(() => windowVerdict(seg, ctx))],
    ]
    const verdicts = sources.map(([, v]) => v.verdict)
    if (verdicts.includes('game') && verdicts.includes('player')) {
        return { class: 'low_confidence', reason: 'tag_conflict', category: 'tag_conflict' }
    }
    const game = sources.find(([, v]) => v.verdict === 'game') // order: device tag, track match, playback window
    if (game) {
        const [, v] = game
        /** @type {Classification} */
        const out = { class: 'excluded', reason: v.category, category: v.category }
        const matchSrc = sources[1][1]
        const m = matchSrc.verdict === 'game' ? matchSrc.m : null
        const windowSrc = sources[2][1]
        if (m?.track) {
            out.trackTitle = m.track.title
            const [s, e] = spanOf(seg)
            let ref = null
            try { ref = ctx.windows.windowForTrack(m.track.path, s, e) } catch { ref = null }
            if (ref) out.windowRef = ref
            out.match = {
                track: m.track, position: m.position, similarity: m.similarity,
                continuation: matchSrc.continuation, untimed: !ref,
            }
        }
        if (!out.windowRef && windowSrc.windowRef) out.windowRef = windowSrc.windowRef
        if (!out.windowRef && v.windowRef) out.windowRef = v.windowRef
        if (out.trackTitle === undefined && out.windowRef?.title !== undefined) out.trackTitle = out.windowRef.title
        return out
    }
    const low = sources.find(([, v]) => v.verdict === 'low')
    if (low) {
        const [, v] = low
        const out = { class: 'low_confidence', reason: v.category, category: v.category }
        if (v.windowRef) out.windowRef = v.windowRef
        return out
    }
    return { class: 'player', reason: null }
}
/**
 * Lyric continuation reclassification (Requirement 27.6). Given a newly matched segment, returns those
 * earlier `player` segments (callers pass only segments in decision windows that have not closed) that
 * are adjacent to it and continue the lyrics, each with its excluded classification.
 * @param {{track:object, position:object, startMs:number, endMs:number}} match
 * @param {Array<object>} earlier  segments with startMs, endMs, text
 * @param {{ audioCfg:object, windows?:object, matcher:object }} ctx
 * @returns {Array<{ seg:object, classification:Classification }>}
 */
export function reclassifyContinuations(match, earlier, ctx) {
    const out = []
    if (!ctx?.audioCfg?.enabled || !match?.track || !match.position) return out
    for (const seg of Array.isArray(earlier) ? earlier : []) {
        try {
            const [s, e] = spanOf(seg)
            if (!finite(s) || !finite(e)) continue
            const before = e <= match.startMs
            const gapSec = before ? (match.startMs - e) / 1000 : s >= match.endMs ? (s - match.endMs) / 1000 : 0
            const c = ctx.matcher.continues(seg.text ?? '', {
                track: match.track, position: match.position, direction: before ? 'before' : 'after', gapSec,
            })
            if (c.verdict !== 'game') continue
            let ref = null
            try { ref = ctx.windows?.windowForTrack(match.track.path, s, e) ?? null } catch { ref = null }
            const classification = {
                class: 'excluded', reason: 'track_match', category: 'track_match', trackTitle: match.track.title,
                match: { track: match.track, position: c.position, similarity: c.similarity, continuation: true, untimed: !ref },
            }
            if (ref) classification.windowRef = ref
            out.push({ seg, classification })
        } catch { /* a failing reclassification leaves the segment as it was */ }
    }
    return out
}
