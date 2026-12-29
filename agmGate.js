import { timingSafeEqual } from 'crypto'

export const AGM_NAME = 'AI'

// Events an authenticated AGM socket may emit (everything else is dropped)
export const AGM_ALLOWED_EVENTS = Object.freeze([
    'gm',
    'clue',
    'audioclue',
    'tickitem',
])

export function secretMatches(presented, expected) {
    if (typeof expected !== 'string' || expected === '') return false // fail closed
    if (typeof presented !== 'string') return false
    const a = Buffer.from(presented)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
}

function isObject(value) {
    return value !== null && typeof value === 'object'
}

export function allowGmName(socket, data) {
    if (socket?.data?.isAgm) {
        if (!isObject(data)) return false
        data.gm = AGM_NAME // the bot cannot impersonate a human
        return true
    }
    const claimsAi =
        String(data?.gm ?? '')
            .trim()
            .toLowerCase() === 'ai'
    return !claimsAi // humans cannot use the reserved name
}

export function validInstance(data, instanceCount) {
    return (
        isObject(data) &&
        Number.isInteger(data.instance) &&
        Number.isInteger(instanceCount) &&
        data.instance >= 0 &&
        data.instance < instanceCount
    )
}

export function agmEventAllowed(eventName) {
    return AGM_ALLOWED_EVENTS.includes(eventName)
}

/**
 * Shared guard for the clue, audioclue and tickitem handlers.
 * Never throws; returns true only when the event may be processed.
 * ctx: { instances, state, tick_items, agm_paused, agm_enabled }
 */
export function guard(socket, data, kind, ctx) {
    try {
        const count = Array.isArray(ctx?.instances) ? ctx.instances.length : 0
        if (!validInstance(data, count)) return false
        if (!allowGmName(socket, data)) return false
        if (socket?.data?.isAgm) {
            const i = data.instance
            if (ctx.agm_paused?.[i]) return false
            if (typeof ctx.agm_enabled !== 'function' || !ctx.agm_enabled(i))
                return false
            if (kind === 'tickitem') {
                if (ctx.state?.[i] !== 'running') return false
                const items = ctx.tick_items?.[i]
                if (!isObject(items)) return false
                if (
                    typeof data.item !== 'string' ||
                    !Object.hasOwn(items, data.item)
                ) {
                    return false
                }
                if (typeof data.value !== 'boolean') return false
                if (Boolean(items[data.item]) === data.value) return false // idempotent
            } else if (kind === 'clue') {
                if (typeof data.clue !== 'string') return false
            } else if (kind === 'audioclue') {
                if (typeof data.audioclue !== 'string') return false
            } else {
                return false
            }
        }
        return true
    } catch {
        return false
    }
}
