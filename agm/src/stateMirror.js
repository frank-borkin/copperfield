// Pure state mirror. Applies each server `status` snapshot and produces events.
// No I/O, no clock reads (the caller supplies nowMs).

const AGM_NAME = 'AI'
const MAX_SEEN = 200

/**
 * @typedef {Object} InstanceView
 * @property {boolean} initialised
 * @property {number|null} instanceId       // the id carried by `status.instance`
 * @property {string|null} state            // 'reset' | 'intro' | 'running' | ...
 * @property {Set<string>} ticked           // mirrors status.tick_items exactly
 * @property {Set<string>} reversed         // AGM ticks later unticked by someone else
 * @property {boolean} paused
 * @property {boolean} enabled
 * @property {string[]} seen                // de-duplication keys, oldest first
 *
 * @typedef {Object} MirrorEvent
 * @property {'tick_on'|'tick_off'|'human_clue'|'human_audioclue'|'agm_audioclue'|'paused'|'resumed'|'state_changed'} type
 * @property {number} atMs
 * @property {string} [item]
 * @property {string} [text]
 * @property {string} [gm]
 * @property {number} [t]                 // server time of an audio clue (last_actions[].t)
 * @property {string} [path]              // media path of an audio clue
 * @property {boolean} [byAgm]
 * @property {string} [from]
 * @property {string} [to]
 */

/** @returns {InstanceView} */
export function createInstanceView() {
    return {
        initialised: false,
        instanceId: null,
        state: null,
        ticked: new Set(),
        reversed: new Set(),
        paused: false,
        enabled: true,
        seen: [],
    }
}

/**
 * Map each instance id to its array index, flattening `games[].instances` in
 * order exactly as the server does.
 * @param {{instances?: {id:number}[]}[]} games
 * @returns {Map<number, number>}
 */
export function buildInstanceIndexMap(games) {
    const map = new Map()
    let index = 0
    for (const game of games || []) {
        for (const inst of game?.instances || []) {
            map.set(inst.id, index)
            index++
        }
    }
    return map
}

/**
 * Array index for the instance id carried by a `status` payload, or undefined.
 * @param {Map<number, number>} idToIndex
 * @param {{instance?: number}} status
 * @returns {number|undefined}
 */
export function instanceIndexFor(idToIndex, status) {
    return idToIndex.get(status?.instance)
}

function ownItems(ownRecent) {
    if (!ownRecent) return new Set()
    if (ownRecent.ticksByAgm instanceof Set) return ownRecent.ticksByAgm
    if (ownRecent instanceof Set) return ownRecent
    if (Array.isArray(ownRecent)) return new Set(ownRecent)
    return new Set()
}

function tickedSet(tickItems) {
    const out = new Set()
    if (tickItems && typeof tickItems === 'object') {
        for (const [item, value] of Object.entries(tickItems)) {
            if (value === true) out.add(item)
        }
    }
    return out
}

function stripTags(text) {
    return String(text).replace(/<br\s*\/?>/gi, '').trim()
}

/**
 * Parse the newest-first HTML `log` string for clue lines. Used only when the
 * server does not send `last_actions`.
 * @param {string} log
 * @returns {{gm:string, type:'clue'|'audioclue', text:string, key:string}[]}
 */
export function parseLogActions(log) {
    if (typeof log !== 'string' || log === '') return []
    const out = []
    const lines = log.split(/<br\s*\/?>/i)
    const counts = new Map()
    // Oldest first, so repeated identical lines get stable occurrence numbers.
    for (let i = lines.length - 1; i >= 0; i--) {
        const m = /^(\d{1,3}:\d{2}) (.+?) sent (clue|audioclue): ([\s\S]*)$/.exec(lines[i].trim())
        if (!m) continue
        const [, clock, gm, type, text] = m
        const base = `log|${clock}|${gm}|${type}|${text}`
        const n = (counts.get(base) || 0) + 1
        counts.set(base, n)
        out.push({ gm, type, text: stripTags(text), key: `${base}|${n}` })
    }
    return out
}

function humanActions(status) {
    const out = []
    if (Array.isArray(status.last_actions)) {
        for (const a of status.last_actions) {
            if (!a || typeof a !== 'object') continue
            if (a.type !== 'clue' && a.type !== 'audioclue') continue
            const byAgm = String(a.gm ?? '').trim().toLowerCase() === AGM_NAME.toLowerCase()
            if (byAgm && a.type !== 'audioclue') continue
            out.push({
                byAgm,
                gm: a.gm,
                type: a.type,
                text: a.text,
                t: a.t,
                key: `la|${a.t}|${a.type}`,
            })
        }
        return out
    }
    for (const a of parseLogActions(status.log)) {
        const byAgm = a.gm.trim().toLowerCase() === AGM_NAME.toLowerCase()
        if (byAgm && a.type !== 'audioclue') continue
        out.push({ ...a, byAgm })
    }
    return out
}

/**
 * Apply one status snapshot.
 *
 * @param {InstanceView|null|undefined} prev
 * @param {Object} status                     // server `status` payload
 * @param {number} nowMs
 * @param {Set<string>|string[]|{ticksByAgm:Set<string>}} [ownRecent]  // items the AGM ticked
 * @returns {{ state: InstanceView, events: MirrorEvent[] }}
 */
export function applyStatus(prev, status, nowMs, ownRecent) {
    const before = prev || createInstanceView()
    const events = []
    const own = ownItems(ownRecent)

    const newState = typeof status?.state === 'string' ? status.state : before.state
    const wasReset = newState === 'reset'
    const stateChanged = before.initialised && newState !== before.state

    if (stateChanged) {
        events.push({ type: 'state_changed', atMs: nowMs, from: before.state, to: newState })
    }

    // Ticks. A return to `reset` clears everything without reporting tick_off.
    const ticked = wasReset ? new Set() : tickedSet(status?.tick_items)
    const reversed = wasReset ? new Set() : new Set(before.reversed)
    if (!wasReset) {
        for (const item of ticked) {
            if (!before.ticked.has(item)) {
                events.push({ type: 'tick_on', atMs: nowMs, item, byAgm: own.has(item) })
            }
        }
        for (const item of before.ticked) {
            if (ticked.has(item)) continue
            const byAgm = own.has(item)
            events.push({ type: 'tick_off', atMs: nowMs, item, byAgm })
            if (byAgm) reversed.add(item)
        }
    }

    // Human clues, de-duplicated across snapshots.
    let seen = wasReset || (stateChanged && before.state === 'reset') ? [] : before.seen
    const seenSet = new Set(seen)
    const added = []
    if (!wasReset) {
        for (const a of humanActions(status || {})) {
            if (seenSet.has(a.key)) continue
            seenSet.add(a.key)
            added.push(a.key)
            const ev = {
                type: a.type === 'audioclue' ? (a.byAgm ? 'agm_audioclue' : 'human_audioclue') : 'human_clue',
                atMs: nowMs,
                gm: a.gm,
                text: a.text,
            }
            // Audio clues carry the media path (the server puts it in `text`) for the
            // playback windows and the echo guard.
            if (a.type === 'audioclue') {
                ev.path = a.text
                if (a.byAgm) ev.byAgm = true
            }
            if (a.t !== undefined) ev.t = a.t
            events.push(ev)
        }
    }
    seen = [...seen, ...added].slice(-MAX_SEEN)

    // Pause flag. A missing field leaves the previous value.
    const paused = typeof status?.agm_paused === 'boolean' ? status.agm_paused : before.paused
    if (before.initialised && paused !== before.paused) {
        events.push({ type: paused ? 'paused' : 'resumed', atMs: nowMs })
    }
    const enabled = typeof status?.agm_enabled === 'boolean' ? status.agm_enabled : before.enabled

    return {
        state: {
            initialised: true,
            instanceId: Number.isInteger(status?.instance) ? status.instance : before.instanceId,
            state: newState,
            ticked,
            reversed,
            paused,
            enabled,
            seen,
        },
        events,
    }
}
