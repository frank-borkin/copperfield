// Pure clue selection. No I/O, no clock reads.
//
// `library` is the game object as passed to the `gm` callback (and as stored
// in config/games.json): `clues` is { Category: string[] } and `audioclues`
// is { Category: [{ "<mp3 path>": "<label>" }] }. Either may be absent.
// See agm/config/GAMES_SHAPE.md.

const GENERAL = 'General'

/** Same replacement gm.html applies before emitting a clue. */
export function toWire(text) {
    return text.replace(/\n/g, '<br>')
}

function isObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function categoryClues(library, category) {
    const clues = isObject(library?.clues) ? library.clues : {}
    const list = Object.prototype.hasOwnProperty.call(clues, category) ? clues[category] : null
    return Array.isArray(list) ? list : null
}

/** Set of every audio path in the game's `audioclues`. */
function audioPaths(library) {
    const paths = new Set()
    const audio = isObject(library?.audioclues) ? library.audioclues : {}
    for (const entries of Object.values(audio)) {
        if (!Array.isArray(entries)) continue
        for (const entry of entries) {
            if (isObject(entry)) for (const p of Object.keys(entry)) paths.add(p)
        }
    }
    return paths
}

function hasOwn(obj, key) {
    return isObject(obj) && Object.prototype.hasOwnProperty.call(obj, key)
}

/**
 * Human clues arrive from `status` with `\n` already replaced by `<br>`, so a
 * clue counts as sent when either form is in `sentTexts`.
 */
function wasSent(sentTexts, text) {
    if (!sentTexts) return false
    return sentTexts.has(text) || sentTexts.has(toWire(text))
}

function build({ text, category, puzzle, stage, audioVersions, validAudio, sentAudio }) {
    const audioPath = hasOwn(audioVersions, text) ? audioVersions[text] : undefined
    if (
        typeof audioPath === 'string' &&
        validAudio.has(audioPath) &&
        !(sentAudio && sentAudio.has(audioPath))
    ) {
        return { kind: 'audioclue', text: toWire(text), audioPath, puzzle, stage, category }
    }
    return { kind: 'clue', text: toWire(text), puzzle, stage, category }
}

/**
 * Choose the next clue for a puzzle (Requirements 7.3, 7.4, 7.5, 7.7).
 *
 * 1. The first stage of the puzzle whose text has not been sent by any gm.
 * 2. Otherwise the first unsent clue in the `General` category.
 * 3. Otherwise null.
 *
 * Text is returned exactly as in the library, with `\n` replaced by `<br>`.
 * When `audioVersions[text]` names a path present in the game's `audioclues`
 * and not in `sentAudio`, an `audioclue` is returned instead of a `clue`.
 *
 * @param {Object} args
 * @param {Object} args.library
 * @param {{stages?: {category:string,text:string}[]}} [args.puzzleCfg]
 * @param {Object<string,string>} [args.audioVersions]
 * @param {import('./progress.js').Progress} args.progress
 * @param {string} args.puzzle
 * @param {Set<string>} [args.sentAudio]   defaults to progress.sentAudio
 * @returns {{ kind:'clue'|'audioclue', text:string, audioPath?:string,
 *            puzzle:string, stage:number, category:string } | null}
 */
export function selectClue({ library, puzzleCfg, audioVersions, progress, puzzle, sentAudio }) {
    const sentTexts = progress?.sentTexts
    const audioSent = sentAudio ?? progress?.sentAudio
    const validAudio = audioPaths(library)
    const common = { puzzle, audioVersions, validAudio, sentAudio: audioSent }

    const stages = Array.isArray(puzzleCfg?.stages) ? puzzleCfg.stages : []
    for (let i = 0; i < stages.length; i++) {
        const { category, text } = stages[i] ?? {}
        if (typeof text !== 'string') continue
        // Only offer text that is verbatim in the library.
        const list = categoryClues(library, category)
        if (!list || !list.includes(text)) continue
        if (wasSent(sentTexts, text)) continue
        return build({ ...common, text, category, stage: i })
    }

    const general = categoryClues(library, GENERAL) ?? []
    for (let i = 0; i < general.length; i++) {
        const text = general[i]
        if (typeof text !== 'string' || wasSent(sentTexts, text)) continue
        return build({ ...common, text, category: GENERAL, stage: i })
    }
    return null
}

/**
 * Check an instance overlay against the library. Returns a list of error
 * strings; a non-empty list disables the instance (Requirement 7.3, 7.7).
 *
 * @param {Object} library
 * @param {{puzzles?: Object<string,{stages?:{category:string,text:string}[]}>,
 *          audioVersions?: Object<string,string>}} instanceCfg
 * @returns {string[]}
 */
export function validateOverlay(library, instanceCfg) {
    const errors = []
    const puzzles = instanceCfg?.puzzles ?? {}
    const tickItems = isObject(library?.tickItems) ? library.tickItems : null
    const allClues = new Set()
    if (isObject(library?.clues)) {
        for (const list of Object.values(library.clues)) {
            if (Array.isArray(list)) for (const t of list) allClues.add(t)
        }
    }

    for (const [puzzle, cfg] of Object.entries(puzzles)) {
        if (tickItems && !hasOwn(tickItems, puzzle)) {
            errors.push(`puzzles.${puzzle}: not a Tick_Item of the game`)
        }
        const stages = cfg?.stages
        if (!Array.isArray(stages) || stages.length === 0) {
            errors.push(`puzzles.${puzzle}.stages: must be a non-empty array`)
            continue
        }
        stages.forEach((stage, i) => {
            const where = `puzzles.${puzzle}.stages[${i}]`
            if (typeof stage?.category !== 'string' || typeof stage?.text !== 'string') {
                errors.push(`${where}: category and text must be strings`)
                return
            }
            const list = categoryClues(library, stage.category)
            if (!list) {
                errors.push(`${where}: category "${stage.category}" not found in the Clue_Library`)
            } else if (!list.includes(stage.text)) {
                errors.push(`${where}: text not found verbatim in category "${stage.category}"`)
            }
        })
    }

    const versions = instanceCfg?.audioVersions ?? {}
    const validAudio = audioPaths(library)
    for (const [text, path] of Object.entries(versions)) {
        if (!allClues.has(text)) {
            errors.push(`audioVersions: clue text not found verbatim in the Clue_Library: ${JSON.stringify(text)}`)
        }
        if (typeof path !== 'string' || !validAudio.has(path)) {
            errors.push(`audioVersions: path not found in the game's audioclues: ${JSON.stringify(path)}`)
        }
    }
    return errors
}
