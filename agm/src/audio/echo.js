// Audio clue echo handling (Requirement 28). Local only: reference text comes from configuration and
// the Clue_Library and is compared with the matcher's similarity. No network, no model access.
// Provider code must not import this module (it uses Track_List text; see eslint.config.js).

import { normalise, similarity } from './trackMatcher.js'

const finite = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const DEFAULT_MAX_AGE_SEC = 120

const toWords = (text) => {
    const n = normalise(text)
    return n ? n.split(' ') : []
}

/**
 * @param {Object} o
 * @param {Object} o.cfg        game audio config: `echo` { recentClueSec, reactionWindowSec },
 *                              `trackMatch` { threshold, lowerThreshold, minWords }, latencySec, extraSec,
 *                              clipDefaultSec, maxTranscriptAgeSec
 * @param {Object} [o.matcher]  accepted for interface symmetry; similarity comes from trackMatcher.js
 * @param {Object} [o.library]  game object: `audioclues` is { Category: [{ "<path>": "<label>" }] }
 * @param {Object} [o.overlay]  instance config: `audioVersions` is { "<clue text>": "<path>" }
 * @param {Array<{path:string,lyrics?:string,durationSec?:number}>} [o.tracks]
 * @param {Object} [o.clock]
 */
export function createEchoGuard({ cfg, library, overlay, tracks }) {
    const recentMs = finite(cfg?.echo?.recentClueSec) * 1000
    const reactionMs = finite(cfg?.echo?.reactionWindowSec) * 1000
    const threshold = finite(cfg?.trackMatch?.threshold, 1)
    const lower = finite(cfg?.trackMatch?.lowerThreshold, threshold)
    const minWords = Math.max(1, finite(cfg?.trackMatch?.minWords, 1))
    const keepMs = finite(cfg?.maxTranscriptAgeSec, DEFAULT_MAX_AGE_SEC) * 1000

    const trackByPath = new Map()
    for (const t of Array.isArray(tracks) ? tracks : []) {
        if (t && typeof t.path === 'string') trackByPath.set(t.path, t)
    }

    /** @type {Array<{path:string, startMs:number, endMs:number, origin?:string}>} */
    let clues = []

    const windowEndMs = (path, startMs) => {
        const t = trackByPath.get(path)
        const nominal = t && finite(t.durationSec, -1) >= 0 ? t.durationSec : finite(cfg?.clipDefaultSec)
        return startMs + (finite(cfg?.latencySec) + nominal + finite(cfg?.extraSec)) * 1000
    }

    const referenceTextOf = (path) => {
        const lyrics = trackByPath.get(path)?.lyrics
        if (typeof lyrics === 'string' && lyrics.trim()) return lyrics

        const versions = overlay?.audioVersions
        if (versions && typeof versions === 'object') {
            for (const [text, p] of Object.entries(versions)) {
                if (p === path && typeof text === 'string' && text.trim()) return text
            }
        }

        const audio = library?.audioclues
        if (audio && typeof audio === 'object') {
            for (const entries of Object.values(audio)) {
                if (!Array.isArray(entries)) continue
                for (const entry of entries) {
                    const label = entry && typeof entry === 'object' ? entry[path] : undefined
                    if (typeof label === 'string' && label.trim()) return label
                }
            }
        }
        return null
    }

    return {
        /** Records a Recent_Audio_Clue for every audio clue, AGM or human (Requirement 28.1). */
        onAudioClue(path, eventMs, origin) {
            if (typeof path !== 'string' || !Number.isFinite(eventMs)) return
            if (clues.some((c) => c.path === path && c.startMs === eventMs)) return // idempotent rebuilds
            clues.push({ path, startMs: eventMs, endMs: windowEndMs(path, eventMs), origin })
        },

        /** True while any Recent_Audio_Clue is within `recentClueSec` of its event (for `recentAudioClue`). */
        hasRecent(nowMs) {
            return clues.some((c) => nowMs >= c.startMs && nowMs <= c.startMs + recentMs)
        },

        /** Lyrics or script, else overlay clue text, else library audio label, else null (Requirement 28.5). */
        referenceText(path) {
            return referenceTextOf(path)
        },

        /**
         * @param {{startMs:number, text:string}} seg  a segment the classifier left as `player`
         * @param {number} nowMs
         * @returns {{result:'ok'|'echo'|'low', path?:string, reason?:string}}
         */
        check(seg, nowMs) {
            if (Number.isFinite(nowMs)) {
                // Drop records no segment can still refer to.
                clues = clues.filter((c) => c.endMs + reactionMs + keepMs >= nowMs)
            }
            const start = seg?.startMs
            if (!Number.isFinite(start)) return { result: 'ok' }
            const applicable = clues.filter((c) => start >= c.startMs && start <= c.endMs + reactionMs)
            if (applicable.length === 0) return { result: 'ok' }

            const words = toWords(seg.text)
            let low = null
            let noText = null
            for (const c of applicable) {
                const ref = referenceTextOf(c.path)
                if (ref === null) {
                    noText ??= { result: 'low', path: c.path, reason: 'no_comparison_text' }
                    continue
                }
                if (words.length < minWords) continue
                const s = similarity(words, toWords(ref))
                if (s >= threshold) return { result: 'echo', path: c.path, reason: 'repeats_audio_clue' }
                if (s >= lower) low ??= { result: 'low', path: c.path, reason: 'echo_uncertain' }
            }
            return low ?? noText ?? { result: 'ok' }
        },
    }
}
