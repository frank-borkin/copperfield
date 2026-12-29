// Playback_Windows: intervals during which game audio (intro, audio clues, background music) is
// expected to be audible in a room (Requirements 26.4 to 26.8).
// Pure: no I/O. The caller supplies event times; `clock` is accepted for interface symmetry only.

/**
 * @typedef {{ id:string, kind:'intro'|'audioclue'|'background', source:string, title?:string,
 *             startMs:number, endMs:number|null }} PlaybackWindow
 */

const DEFAULT_MAX_AGE_SEC = 120

const finite = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d)

/**
 * @param {Object} o
 * @param {Object} o.cfg      audio exclusion config (introMedia, backgroundTrack, backgroundStates,
 *                            introDefaultSec, clipDefaultSec, latencySec, extraSec) plus maxTranscriptAgeSec
 * @param {Array<{path:string,title?:string,durationSec?:number}>} [o.tracks]
 * @param {Object} [o.clock]
 */
export function createPlaybackWindows({ cfg, tracks }) {
    const backgroundStates = Array.isArray(cfg?.backgroundStates) ? cfg.backgroundStates : ['running']
    const maxAgeMs = finite(cfg?.maxTranscriptAgeSec, DEFAULT_MAX_AGE_SEC) * 1000
    const byPath = new Map()
    for (const t of Array.isArray(tracks) ? tracks : []) {
        if (t && typeof t.path === 'string') byPath.set(t.path, t)
    }

    /** @type {PlaybackWindow[]} */
    let all = []

    const lengthMs = (path, defaultSec) => {
        const t = path ? byPath.get(path) : undefined
        const nominal = t && finite(t.durationSec, -1) >= 0 ? t.durationSec : finite(defaultSec)
        return (finite(cfg?.latencySec) + nominal + finite(cfg?.extraSec)) * 1000
    }

    const titleOf = (path) => (path ? byPath.get(path)?.title : undefined)

    function add(kind, source, eventMs, defaultSec) {
        if (!Number.isFinite(eventMs)) return null
        const id = `${kind}:${source}:${eventMs}`
        const existing = all.find((w) => w.id === id)
        if (existing) return existing // rebuilds from last_actions are idempotent
        /** @type {PlaybackWindow} */
        const w = { id, kind, source, startMs: eventMs, endMs: eventMs + lengthMs(source, defaultSec) }
        const title = titleOf(source)
        if (title !== undefined) w.title = title
        all.push(w)
        return w
    }

    const view = (w, toMs) => ({ ...w, endMs: w.endMs === null ? toMs : w.endMs })

    return {
        onIntroStart(eventMs) {
            return add('intro', cfg?.introMedia ?? '', eventMs, cfg?.introDefaultSec)
        },

        /** @param {'agm'|'human'} [origin] kept for the caller's records; both build the same window */
        onAudioClue(path, eventMs, origin) { // eslint-disable-line no-unused-vars
            if (typeof path !== 'string') return null
            return add('audioclue', path, eventMs, cfg?.clipDefaultSec)
        },

        /** Opens the background window on entering a background state and closes it on leaving.
         *  Pause is a separate flag in the mirror and never reaches this method. */
        onStateChange(prevState, nextState, eventMs) {
            if (!Number.isFinite(eventMs)) return
            const was = backgroundStates.includes(prevState)
            const now = backgroundStates.includes(nextState)
            const open = all.find((w) => w.kind === 'background' && w.endMs === null)
            if (now && !open) {
                const source = cfg?.backgroundTrack ?? ''
                const w = { id: `background:${source}:${eventMs}`, kind: 'background', source, startMs: eventMs, endMs: null }
                const title = titleOf(source)
                if (title !== undefined) w.title = title
                all.push(w)
            } else if (!now && (was || open) && open) {
                open.endMs = Math.max(open.startMs, eventMs)
            }
        },

        /** Windows touching [fromMs, toMs]; open ones are reported with endMs = toMs. */
        windows(fromMs, toMs) {
            return all
                .filter((w) => w.startMs <= toMs && (w.endMs === null || w.endMs >= fromMs))
                .map((w) => view(w, toMs))
        },

        /** Overlap with the union of intro and audio clue windows only.
         *  @returns {{fraction:number, window:PlaybackWindow|null}} */
        overlap(startMs, endMs) {
            const timed = all.filter((w) => w.kind !== 'background')
            if (!(endMs > startMs)) {
                const hit = timed.find((w) => w.startMs <= startMs && startMs <= w.endMs)
                return hit ? { fraction: 1, window: view(hit, endMs) } : { fraction: 0, window: null }
            }
            const clipped = []
            let best = null
            let bestLen = 0
            for (const w of timed) {
                const s = Math.max(startMs, w.startMs)
                const e = Math.min(endMs, w.endMs)
                if (e <= s) continue
                clipped.push([s, e])
                if (e - s > bestLen) { bestLen = e - s; best = w }
            }
            clipped.sort((a, b) => a[0] - b[0])
            let covered = 0
            let curS = null
            let curE = null
            for (const [s, e] of clipped) {
                if (curE === null || s > curE) {
                    if (curE !== null) covered += curE - curS
                    curS = s; curE = e
                } else if (e > curE) curE = e
            }
            if (curE !== null) covered += curE - curS
            return { fraction: covered / (endMs - startMs), window: best ? view(best, endMs) : null }
        },

        /** Any window (background included) for the track that overlaps the segment, or null. */
        windowForTrack(path, startMs, endMs) {
            const hi = Math.max(startMs, endMs)
            let best = null
            let bestLen = -1
            for (const w of all) {
                if (w.source !== path) continue
                const wEnd = w.endMs === null ? Infinity : w.endMs
                if (w.startMs > hi || wEnd < startMs) continue
                const len = Math.min(hi, wEnd) - Math.max(startMs, w.startMs)
                if (len > bestLen) { bestLen = len; best = w }
            }
            return best ? view(best, hi) : null
        },

        /** Drops closed windows that ended more than maxTranscriptAgeSec before nowMs. */
        prune(nowMs) {
            all = all.filter((w) => w.endMs === null || w.endMs + maxAgeMs >= nowMs)
        },

        /** Clears all windows before a rebuild from last_actions and the mirrored state. */
        reset() {
            all = []
        },
    }
}
