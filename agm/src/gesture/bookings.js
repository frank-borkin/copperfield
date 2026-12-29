// Booking Expected_Team_Size store (Requirements 30.7, 30.9, 33.8).
// One integer per instance. No names and no booking reference are stored.
export function ensureBookingsTable(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS bookings (
            instance INTEGER PRIMARY KEY,
            team_size INTEGER NOT NULL CHECK (team_size > 0),
            set_at TEXT NOT NULL
        );
    `)
}
/**
 * @param {{ db: import('better-sqlite3').Database, clock?: (() => number) | { now: () => number } }} deps
 */
export function createBookings({ db, clock } = {}) {
    const now = typeof clock === 'function' ? clock : clock?.now ? () => clock.now() : () => Date.now()
    ensureBookingsTable(db)
    const upsert = db.prepare(
        `INSERT INTO bookings (instance, team_size, set_at) VALUES (?, ?, ?)
         ON CONFLICT(instance) DO UPDATE SET team_size = excluded.team_size, set_at = excluded.set_at`
    )
    const select = db.prepare('SELECT team_size FROM bookings WHERE instance = ?')
    const remove = db.prepare('DELETE FROM bookings WHERE instance = ?')
    return {
        set(instance, teamSize) {
            if (!Number.isInteger(instance) || instance < 0) throw new Error('instance must be a non-negative integer')
            if (!Number.isInteger(teamSize) || teamSize < 1) throw new Error('team size must be a positive integer')
            upsert.run(instance, teamSize, new Date(now()).toISOString())
        },
        /** @returns {number|null} */
        get(instance) {
            const row = select.get(instance)
            return row ? row.team_size : null
        },
        clear(instance) {
            remove.run(instance)
        },
    }
}
