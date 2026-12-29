// Track_List matching (Requirement 27). Pure and local: no network, no I/O.
// Compares transcript text with the lyrics or script of each Track_List entry.
// Provider code must not import this module (see eslint.config.js).

/** NFKC, lower-case, punctuation to space, collapsed whitespace, trimmed. */
export function normalise(text) {
    if (typeof text !== 'string') return ''
    return text
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

const toWords = (text) => {
    const n = normalise(text)
    return n ? n.split(' ') : []
}

/** Levenshtein ratio `1 - distance / max(len)` in 0..1. */
function ratio(a, b) {
    if (a === b) return 1
    const la = a.length
    const lb = b.length
    const m = Math.max(la, lb)
    if (m === 0) return 1
    if (la === 0 || lb === 0) return 0
    let prev = new Array(lb + 1)
    let cur = new Array(lb + 1)
    for (let j = 0; j <= lb; j++) prev[j] = j
    for (let i = 1; i <= la; i++) {
        cur[0] = i
        const ca = a.charCodeAt(i - 1)
        for (let j = 1; j <= lb; j++) {
            const cost = ca === b.charCodeAt(j - 1) ? 0 : 1
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
        }
        ;[prev, cur] = [cur, prev]
    }
    return 1 - prev[lb] / m
}

/** Best window over lyricsWords. Returns { similarity, start, end } (inclusive word indices). */
function bestWindow(segmentWords, lyricsWords) {
    const n = segmentWords.length
    const none = { similarity: 0, start: -1, end: -1 }
    if (n === 0 || lyricsWords.length === 0) return none
    const segStr = segmentWords.join(' ')
    let best = none
    for (const size of [n, n - 1, n + 1]) {
        if (size < 1) continue
        const w = Math.min(size, lyricsWords.length)
        for (let i = 0; i + w <= lyricsWords.length; i++) {
            const s = ratio(segStr, lyricsWords.slice(i, i + w).join(' '))
            if (s > best.similarity) best = { similarity: s, start: i, end: i + w - 1 }
            if (best.similarity === 1) return best
        }
    }
    return best
}

/** Similarity 0..1 of a word list against a lyrics word list. */
export function similarity(segmentWords, lyricsWords) {
    return bestWindow(segmentWords ?? [], lyricsWords ?? []).similarity
}

const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d)

/**
 * @param {Object} o
 * @param {Array<{path:string,title?:string,lyrics?:string}>} o.tracks
 * @param {{threshold:number,lowerThreshold:number,minWords:number,adjacencyGapSec:number}} o.trackMatch
 */
export function createTrackMatcher({ tracks, trackMatch }) {
    const threshold = num(trackMatch?.threshold, 1)
    const lower = num(trackMatch?.lowerThreshold, threshold)
    const minWords = Math.max(1, num(trackMatch?.minWords, 1))
    const adjacencyGapSec = num(trackMatch?.adjacencyGapSec, 0)

    const entries = []
    for (const t of Array.isArray(tracks) ? tracks : []) {
        if (!t || typeof t.lyrics !== 'string') continue
        const words = toWords(t.lyrics)
        if (words.length) entries.push({ track: t, words })
    }

    const verdictOf = (s) => (s >= threshold ? 'game' : s >= lower ? 'low' : 'none')

    return {
        /** @returns {{verdict:'game'|'low'|'none', track?:object, similarity:number, position?:{start:number,end:number}}} */
        match(text) {
            const words = toWords(text)
            if (words.length < minWords) return { verdict: 'none', similarity: 0 }
            let best = null
            for (const e of entries) {
                const w = bestWindow(words, e.words)
                if (!best || w.similarity > best.similarity) best = { ...w, track: e.track }
            }
            if (!best) return { verdict: 'none', similarity: 0 }
            const verdict = verdictOf(best.similarity)
            if (verdict === 'none') return { verdict, similarity: best.similarity }
            return {
                verdict,
                track: best.track,
                similarity: best.similarity,
                position: { start: best.start, end: best.end },
            }
        },

        /**
         * Lyric continuation test (Requirement 27.6).
         * @param {string} text
         * @param {{track:{path:string}|string, position:{start:number,end:number},
         *          direction?:'after'|'before'|'either', gapSec?:number}} neighbour
         *   `gapSec` is the time between the neighbour's span and this segment's start.
         * @returns {{verdict:'game'|'none', track?:object, similarity:number, position?:{start:number,end:number}}}
         */
        continues(text, neighbour) {
            const none = { verdict: 'none', similarity: 0 }
            const words = toWords(text)
            if (words.length < minWords || !neighbour?.position) return none
            if (typeof neighbour.gapSec === 'number' && Math.abs(neighbour.gapSec) > adjacencyGapSec) return none
            const path = typeof neighbour.track === 'string' ? neighbour.track : neighbour.track?.path
            const entry = entries.find((e) => e.track.path === path)
            if (!entry) return none

            const span = 2 * words.length + 2
            const { start, end } = neighbour.position
            const dir = neighbour.direction ?? 'either'
            let best = { similarity: 0, start: -1, end: -1 }
            if (dir === 'after' || dir === 'either') {
                const from = end + 1
                const w = bestWindow(words, entry.words.slice(from, from + span))
                if (w.similarity > best.similarity) best = { ...w, start: w.start + from, end: w.end + from }
            }
            if (dir === 'before' || dir === 'either') {
                const from = Math.max(0, start - span)
                const w = bestWindow(words, entry.words.slice(from, Math.max(from, start)))
                if (w.similarity > best.similarity) best = { ...w, start: w.start + from, end: w.end + from }
            }
            if (best.start < 0 || best.similarity < lower) return { verdict: 'none', similarity: best.similarity }
            return {
                verdict: 'game',
                track: entry.track,
                similarity: best.similarity,
                position: { start: best.start, end: best.end },
            }
        },
    }
}
