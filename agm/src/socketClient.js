import { io as defaultIo } from 'socket.io-client'
import { buildInstanceIndexMap, instanceIndexFor } from './stateMirror.js'

/**
 * Socket client for the AGM (Requirements 1.1 to 1.4, 2.3 to 2.5, 12.1).
 *
 * Wraps socket.io-client. Every outbound payload carries `gm: 'AI'` and `instance` set to the
 * array index. The client is `unsynced` after every connect and refuses all sends until a
 * `status` has been applied for each enabled instance. If that takes longer than 15 s it writes
 * a `resync_failed` Decision_Log entry and keeps refusing.
 */

export const RESYNC_TIMEOUT_MS = 15_000
export const VERIFY_TIMEOUT_MS = 3_000
export const AGM_GM_NAME = 'AI'

const noop = () => {}
const silentLogger = { info: noop, warn: noop, error: noop, debug: noop }

/**
 * @param {Object} opts
 * @param {{serverUrl:string, instances?:{instanceId:number, enabled?:boolean}[]}} opts.config
 * @param {string} opts.secret                                  // never logged
 * @param {(index:number, status:Object) => (void|boolean)} [opts.onStatus]  // return false if not applied
 * @param {() => void} [opts.onSynced]
 * @param {(reason?:string) => void} [opts.onDisconnect]
 * @param {(games:Object[]) => void} [opts.onGames]              // clue library, incl. tickAverages
 * @param {{info:Function, warn:Function, error:Function}} [opts.logger]
 * @param {{write:(entry:Object)=>number}} [opts.decisionLog]
 * @param {(index:number) => (string|null|undefined)} [opts.sessionIdFor]  // session for action_not_applied rows
 * @param {Function} [opts.ioFactory]                            // defaults to socket.io-client `io`
 * @param {{setTimeout:Function, clearTimeout:Function}} [opts.timers]
 */
export function createSocketClient({
    config,
    secret,
    onStatus = noop,
    onSynced = noop,
    onDisconnect = noop,
    onGames = noop,
    logger = silentLogger,
    decisionLog,
    sessionIdFor = () => null,
    ioFactory = defaultIo,
    timers = { setTimeout, clearTimeout },
}) {
    let idToIndex = new Map()
    let games = []
    let synced = false
    let resyncTimer = null
    let generation = 0
    /** @type {Set<number>} array indexes with a status applied since the last connect */
    let applied = new Set()
    /** @type {Set<{index:number, check:(status:Object)=>boolean, describe:Object, timer:any}>} */
    const pending = new Set()

    const socket = ioFactory(config.serverUrl, {
        auth: { role: 'agm', secret },
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 10000,
    })

    function enabledIndexes() {
        const out = new Set()
        for (const inst of config.instances || []) {
            if (inst?.enabled !== true) continue
            const idx = idToIndex.get(inst.instanceId)
            out.add(idx === undefined ? `missing:${inst.instanceId}` : idx)
        }
        return out
    }

    function clearResyncTimer() {
        if (resyncTimer !== null) timers.clearTimeout(resyncTimer)
        resyncTimer = null
    }

    function clearPending() {
        for (const p of pending) timers.clearTimeout(p.timer)
        pending.clear()
    }

    function markUnsynced() {
        synced = false
        clearResyncTimer()
        clearPending()
    }

    function checkSynced() {
        if (synced) return
        for (const idx of enabledIndexes()) {
            if (!applied.has(idx)) return
        }
        synced = true
        clearResyncTimer()
        onSynced()
    }

    function writeLog(entry) {
        if (!decisionLog) return
        try {
            decisionLog.write(entry)
        } catch (err) {
            logger.error('Decision_Log write failed', { gm: AGM_GM_NAME, kind: entry.kind, error: String(err?.message ?? err) })
        }
    }

    socket.on('connect', () => {
        markUnsynced()
        applied = new Set()
        const myGeneration = ++generation

        resyncTimer = timers.setTimeout(() => {
            resyncTimer = null
            if (synced || myGeneration !== generation) return
            const missing = [...enabledIndexes()].filter((i) => !applied.has(i))
            logger.error('Resync failed: no status for every enabled instance', { gm: AGM_GM_NAME })
            writeLog({
                kind: 'resync_failed',
                sessionId: null,
                reason: `no status within ${RESYNC_TIMEOUT_MS / 1000}s for: ${missing.join(', ')}`,
            })
        }, RESYNC_TIMEOUT_MS)

        socket.emit('gm', (reply) => {
            if (myGeneration !== generation) return
            if (reply && reply.status === 'ok' && Array.isArray(reply.games)) {
                games = reply.games
                idToIndex = buildInstanceIndexMap(games)
                onGames(games)
                // Statuses that raced ahead of this callback cannot be mapped; wait for the next ones.
                checkSynced()
            } else {
                logger.error('gm registration rejected', { gm: AGM_GM_NAME })
            }
        })
    })

    socket.on('status', (status) => {
        const index = instanceIndexFor(idToIndex, status)
        if (index === undefined) return
        const result = onStatus(index, status)
        if (result !== false) {
            applied.add(index)
            checkSynced()
        }
        for (const p of [...pending]) {
            if (p.index !== index) continue
            if (p.check(status)) {
                timers.clearTimeout(p.timer)
                pending.delete(p)
            }
        }
    })

    socket.on('disconnect', (reason) => {
        generation++
        markUnsynced()
        onDisconnect(reason)
    })

    socket.on('connect_error', (err) => {
        if (String(err?.message ?? '').toLowerCase().includes('unauthorized')) {
            logger.error('connect_error: unauthorized', { gm: AGM_GM_NAME })
        } else {
            logger.warn('connect_error', { gm: AGM_GM_NAME, message: String(err?.message ?? err) })
        }
    })

    function verify(index, check, describe) {
        const p = { index, check, describe, timer: null }
        p.timer = timers.setTimeout(() => {
            if (!pending.delete(p)) return
            logger.warn('action_not_applied', { gm: AGM_GM_NAME, instance: index, ...describe })
            const sessionId = sessionIdFor(index)
            if (sessionId) {
                writeLog({
                    kind: 'action_not_applied',
                    sessionId,
                    instance: index,
                    action: describe.action,
                    item: describe.item,
                    text: describe.text,
                    reason: `change not seen in status within ${VERIFY_TIMEOUT_MS / 1000}s`,
                })
            }
        }, VERIFY_TIMEOUT_MS)
        pending.add(p)
    }

    function canSend(index) {
        return synced && socket.connected !== false && Number.isInteger(index) && index >= 0 && index < idToIndex.size
    }

    return {
        /** True when sends are allowed. */
        isSynced: () => synced,
        getGames: () => games,
        getIndexMap: () => new Map(idToIndex),

        /** @returns {boolean} false when refused */
        sendClue(index, text) {
            if (!canSend(index)) return false
            socket.emit('clue', { instance: index, clue: text, gm: AGM_GM_NAME })
            verify(index, (s) => s?.clue === text, { action: 'clue', text })
            return true
        },

        /** @returns {boolean} false when refused */
        sendAudioClue(index, path) {
            if (!canSend(index)) return false
            socket.emit('audioclue', { instance: index, audioclue: path, gm: AGM_GM_NAME })
            verify(index, (s) => s?.audioclue === path, { action: 'audioclue', text: path })
            return true
        },

        /** @returns {boolean} false when refused */
        sendTick(index, item, value) {
            if (!canSend(index)) return false
            const v = value === true
            socket.emit('tickitem', { instance: index, item, value: v, gm: AGM_GM_NAME })
            verify(index, (s) => (s?.tick_items?.[item] === true) === v, { action: 'tick', item })
            return true
        },

        close() {
            generation++
            markUnsynced()
            socket.close()
        },
    }
}
