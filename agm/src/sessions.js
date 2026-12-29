// Session manager. A Session is one play of a game in an Instance.
// Session ids are local to the AGM: they are never sent to a model or to the server.
import { randomUUID } from 'node:crypto'
import { createBookings } from './gesture/bookings.js'

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function ensureSessionsTable(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
            session_id TEXT PRIMARY KEY,
            instance INTEGER NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT,
            erased_at TEXT
        );
        CREATE INDEX IF NOT EXISTS sessions_instance_open ON sessions (instance, ended_at);
    `)
}

/**
 * @param {{ db: import('better-sqlite3').Database,
 *           clock?: (() => number) | { now: () => number },
 *           uuid?: () => string }} deps
 *   clock returns epoch milliseconds; uuid returns a UUID v4 string.
 */
export function createSessionManager({ db, clock, uuid } = {}) {
    const now = typeof clock === 'function' ? clock : clock?.now ? () => clock.now() : () => Date.now()
    const newId = uuid || randomUUID
    const iso = () => new Date(now()).toISOString()

    ensureSessionsTable(db)
    const bookings = createBookings({ db, clock: now })

    const selectOpen = db.prepare(
        'SELECT session_id FROM sessions WHERE instance = ? AND ended_at IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1'
    )
    const insert = db.prepare('INSERT INTO sessions (session_id, instance, started_at) VALUES (?, ?, ?)')
    const closeAll = db.prepare('UPDATE sessions SET ended_at = ? WHERE instance = ? AND ended_at IS NULL')

    function current(instance) {
        const row = selectOpen.get(instance)
        return row ? row.session_id : null
    }

    return {
        // Opens a session on 'running' when none is open (the first running after reset, or a
        // restart while still running, which resumes the persisted session). Closes on 'reset'.
        // Returns the session id that was opened or closed, or null when nothing changed.
        onState(instance, prevState, nextState) {
            if (nextState === 'reset') {
                const open = current(instance)
                if (open === null) return null
                closeAll.run(iso(), instance)
                bookings.clear(instance) // the booking value lives only until the session closes
                return open
            }
            if (nextState === 'running' && current(instance) === null) {
                const id = newId()
                insert.run(id, instance, iso())
                return id
            }
            return null
        },
        current,
    }
}
