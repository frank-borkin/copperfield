/**
 * Region selection (Requirements 36.2, 36.3, 36.4, 37.1, 37.7, 38.3). Pure.
 *
 * @typedef {{ changed?:boolean, occluded?:boolean, prolongedOcclusion?:boolean }} RegionFlags
 * @typedef {{ region:string, reason:'region_change'|'transcript_evidence'|'both' }} RegionForward
 */

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Local whole-word, case-insensitive match of any keyword in redacted player speech.
 * Keywords with no letters or digits are ignored. No keywords means no evidence.
 * @param {string[]|undefined} keywords
 * @param {string[]|string|undefined} speech  redacted player speech segments
 * @returns {boolean}
 */
export function matchesEvidenceKeywords(keywords, speech) {
    if (!Array.isArray(keywords) || keywords.length === 0) return false
    const text = Array.isArray(speech) ? speech.join('\n') : String(speech ?? '')
    if (!text) return false
    for (const kw of keywords) {
        if (typeof kw !== 'string') continue
        const k = kw.trim()
        if (!k || !/[\p{L}\p{N}]/u.test(k)) continue
        const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(k)}(?![\\p{L}\\p{N}_])`, 'iu')
        if (re.test(text)) return true
    }
    return false
}

/**
 * Evidence map: evidence[tickItem] is true when speech matches that item's keywords.
 * @param {Record<string,{evidenceKeywords?:string[]}>} puzzles
 * @param {string[]|string} speech
 * @returns {Record<string, boolean>}
 */
export function evidenceFromSpeech(puzzles, speech) {
    const out = {}
    for (const [item, p] of Object.entries(puzzles || {})) {
        out[item] = matchesEvidenceKeywords(p?.evidenceKeywords, speech)
    }
    return out
}

/**
 * @param {{ regions: {id:string, tickItem?:string}[], perRegion: Record<string,RegionFlags>,
 *           evidence: Record<string,boolean>, suspended?: boolean }} input
 * @returns {{ forward: RegionForward[] }}
 */
export function planRegions({ regions, perRegion, evidence, suspended }) {
    if (suspended) return { forward: [] }
    const forward = []
    for (const region of regions || []) {
        const f = perRegion?.[region.id] || {}
        if (f.prolongedOcclusion) continue
        const change = Boolean(f.changed) && !f.occluded
        const transcript = region.tickItem !== undefined && evidence?.[region.tickItem] === true
        if (!change && !transcript) continue
        forward.push({
            region: region.id,
            reason: change && transcript ? 'both' : change ? 'region_change' : 'transcript_evidence',
        })
    }
    return { forward }
}
