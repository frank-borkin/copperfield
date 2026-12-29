// Pure per-instance progress model. No I/O, no clock reads.

/**
 * @typedef {Object} Progress
 * @property {Set<string>} ticked
 * @property {Set<string>} ticksByAgm
 * @property {Set<string>} reversed          // never re-ticked this session
 * @property {Object<string,number>} stageSent   // puzzle -> next stage index
 * @property {Set<string>} sentTexts         // verbatim clue texts, any gm
 * @property {Set<string>} sentAudio         // audio paths, any gm
 * @property {number|null} lastClueAtMs      // any gm
 * @property {number|null} lastTickAtMs
 */

/** @returns {Progress} */
export function createProgress() {
    return {
        ticked: new Set(),
        ticksByAgm: new Set(),
        reversed: new Set(),
        stageSent: {},
        sentTexts: new Set(),
        sentAudio: new Set(),
        lastClueAtMs: null,
        lastTickAtMs: null,
    }
}

/**
 * Reset in place when the mirrored server state returns to `reset`.
 * `reversed` is a session-level blacklist and is cleared too.
 * @param {Progress} progress
 * @returns {Progress}
 */
export function resetProgress(progress) {
    progress.ticked.clear()
    progress.ticksByAgm.clear()
    progress.reversed.clear()
    progress.stageSent = {}
    progress.sentTexts.clear()
    progress.sentAudio.clear()
    progress.lastClueAtMs = null
    progress.lastTickAtMs = null
    return progress
}

/**
 * The one place that records a clue the AGM has sent, for voice and gesture requests alike
 * (Requirements 7.5, 7.6, 32.11). Updates `lastClueAtMs`, `sentTexts`, `sentAudio` and `stageSent`.
 * @param {Progress} progress
 * @param {{ kind:'clue'|'audioclue', text:string, audioPath?:string, puzzle?:string, stage?:number, category?:string }} clue
 * @param {number} nowMs
 * @returns {Progress}
 */
export function commitClue(progress, clue, nowMs) {
    progress.lastClueAtMs = nowMs
    progress.sentTexts.add(clue.text)
    if (clue.kind === 'audioclue' && typeof clue.audioPath === 'string') {
        progress.sentAudio.add(clue.audioPath)
    }
    if (clue.category !== 'General' && typeof clue.puzzle === 'string' && Number.isInteger(clue.stage)) {
        const next = clue.stage + 1
        if (next > (progress.stageSent[clue.puzzle] ?? 0)) progress.stageSent[clue.puzzle] = next
    }
    return progress
}

function hasItem(configuredItems, item) {
    if (configuredItems instanceof Set) return configuredItems.has(item)
    if (Array.isArray(configuredItems)) return configuredItems.includes(item)
    if (configuredItems && typeof configuredItems === 'object') {
        return Object.prototype.hasOwnProperty.call(configuredItems, item)
    }
    return false
}

/**
 * True when the item is configured for the game, not yet ticked and not
 * reversed by a human gm (Requirements 6.1, 6.2, 8.5).
 * @param {Progress} progress
 * @param {Set<string>|string[]|Object<string,*>} configuredItems
 * @param {string} item
 * @returns {boolean}
 */
export function tickGuard(progress, configuredItems, item) {
    if (typeof item !== 'string') return false
    if (!hasItem(configuredItems, item)) return false
    if (progress.ticked.has(item)) return false
    if (progress.reversed.has(item)) return false
    return true
}

function validAverage(averages, item) {
    const v = averages ? averages[item] : undefined
    return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * Stall threshold in seconds for a Tick_Item (Requirements 6.4, 6.5).
 *
 * `averages` is the `getAverageTickTimes` map: average time REMAINING at tick.
 * The expected elapsed time for an item is the average remaining at the
 * previous item minus the average remaining at this item. For the first item
 * the previous value is the game length (`opts.gameLengthSec`), if given.
 * A per-puzzle `opts.stallSeconds` overrides everything. When no positive
 * elapsed time can be derived, `defaultSec` is used.
 *
 * @param {Object<string,number>} averages
 * @param {string} item
 * @param {number} defaultSec
 * @param {{ puzzleOrder?: string[], gameLengthSec?: number, stallSeconds?: number }} [opts]
 * @returns {number}
 */
export function stallThreshold(averages, item, defaultSec, opts = {}) {
    const override = opts.stallSeconds
    if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
        return override
    }
    const current = validAverage(averages, item)
    if (current === null) return defaultSec

    const order = Array.isArray(opts.puzzleOrder) ? opts.puzzleOrder : []
    const idx = order.indexOf(item)
    let previous = null
    if (idx > 0) {
        // nearest earlier item that has an average
        for (let i = idx - 1; i >= 0 && previous === null; i--) {
            previous = validAverage(averages, order[i])
        }
    }
    if (previous === null && idx <= 0) {
        const len = opts.gameLengthSec
        if (typeof len === 'number' && Number.isFinite(len)) previous = len
    }
    if (previous === null) return defaultSec

    const elapsed = previous - current
    return elapsed > 0 ? elapsed : defaultSec
}

/**
 * The next unticked puzzle in order, or null when all are ticked.
 * @param {Progress} progress
 * @param {string[]} puzzleOrder
 * @returns {string|null}
 */
export function currentPuzzle(progress, puzzleOrder) {
    for (const item of puzzleOrder || []) {
        if (!progress.ticked.has(item)) return item
    }
    return null
}
