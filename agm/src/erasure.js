import { readdirSync, rmSync, rmdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { UUID_V4 } from './sessions.js'

/**
 * Delete-by-session (Requirement 18.1 to 18.5).
 *
 * The erasure record holds the session id, timestamps, counts and a failure code only. Every
 * step is idempotent, so a request that fails stays `open` and is retried until it completes.
 */
const UUID_ANY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const FAILURE_CODES = Object.freeze({
    SESSION_ACTIVE: 'session_active',
    FRAME_DELETE_FAILED: 'frame_delete_failed',
    BUFFER_PURGE_FAILED: 'buffer_purge_failed',
    LOG_DELETE_FAILED: 'log_delete_failed',
    SESSION_MARK_FAILED: 'session_mark_failed',
})

/** Default file-system port. Tests inject failures by replacing methods. */
export const nodeFs = {
    rm: (path) => rmSync(path, { force: true }),
    rmdir: (path) => rmdirSync(path),
    readdir: (path) => readdirSync(path),
}

export function ensureErasuresTable(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS erasures (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL UNIQUE,
            requested_at TEXT NOT NULL,
            completed_at TEXT,
            status TEXT NOT NULL DEFAULT 'open',
            entries_deleted INTEGER NOT NULL DEFAULT 0,
            frames_deleted INTEGER NOT NULL DEFAULT 0,
            transcripts_deleted INTEGER NOT NULL DEFAULT 0,
            failure_code TEXT
        );
    `)
}

function tableExists(db, name) {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
}

function toNow(clock) {
    if (typeof clock === 'function') return clock
    if (clock && typeof clock.now === 'function') return () => clock.now()
    return () => Date.now()
}

class StepError extends Error {
    constructor(code) {
        super(code)
        this.code = code
    }
}

/**
 * @param {{ db: import('better-sqlite3').Database, frameStore: object,
 *           transcriptBuffer?: { purgeSession?: (sessionId: string) => number },
 *           framesDir?: string, fs?: typeof nodeFs,
 *           clock?: (() => number) | { now: () => number } }} deps
 */
export function createErasure({ db, frameStore, transcriptBuffer, framesDir, fs = nodeFs, clock }) {
    const now = toNow(clock)
    const iso = () => new Date(now()).toISOString()
    ensureErasuresTable(db)

    const insertOpen = db.prepare(
        "INSERT OR IGNORE INTO erasures (session_id, requested_at, status) VALUES (?, ?, 'open')"
    )
    const getRow = db.prepare('SELECT * FROM erasures WHERE session_id = ?')
    const addCounts = db.prepare(
        `UPDATE erasures SET entries_deleted = entries_deleted + @entries,
            frames_deleted = frames_deleted + @frames,
            transcripts_deleted = transcripts_deleted + @transcripts
         WHERE session_id = @sessionId`
    )
    const setFailure = db.prepare("UPDATE erasures SET failure_code = ? WHERE session_id = ? AND status = 'open'")
    const complete = db.prepare(
        "UPDATE erasures SET status = 'complete', completed_at = ?, failure_code = NULL WHERE session_id = ?"
    )
    const openIds = db.prepare("SELECT session_id FROM erasures WHERE status = 'open' ORDER BY id")

    function sessionIsOpen(sessionId) {
        if (!tableExists(db, 'sessions')) return false
        return !!db
            .prepare('SELECT 1 FROM sessions WHERE session_id = ? AND ended_at IS NULL')
            .get(sessionId)
    }

    function deleteFrames(sessionId) {
        if (!tableExists(db, 'frames')) return 0
        const rows = db.prepare('SELECT frame_id FROM frames WHERE session_id = ?').all(sessionId)
        let deleted = 0
        const dropRow = db.prepare('DELETE FROM frames WHERE frame_id = ?')
        try {
            for (const { frame_id: frameId } of rows) {
                const path = frameStore.path(frameId)
                if (path) fs.rm(path) // a missing file counts as deleted
                dropRow.run(frameId) // index row only after its file is gone
                deleted++
                addCounts.run({ sessionId, entries: 0, frames: 1, transcripts: 0 })
            }
            // Files with no index row (left by an interrupted write) are removed too.
            const dir = framesDir ? join(framesDir, sessionId) : (rows.length && frameStore.path(rows[0].frame_id) ? dirname(frameStore.path(rows[0].frame_id)) : null)
            if (dir) {
                let names = []
                try {
                    names = fs.readdir(dir)
                } catch (err) {
                    if (err?.code !== 'ENOENT') throw err
                }
                for (const name of names) fs.rm(join(dir, name))
                try {
                    fs.rmdir(dir)
                } catch (err) {
                    if (err?.code !== 'ENOENT') throw err
                }
            }
        } catch (err) {
            if (err instanceof StepError) throw err
            throw new StepError(FAILURE_CODES.FRAME_DELETE_FAILED)
        }
        return deleted
    }

    function run(sessionId) {
        if (sessionIsOpen(sessionId)) throw new StepError(FAILURE_CODES.SESSION_ACTIVE)
        deleteFrames(sessionId)
        try {
            // Purged buffer segments count with the transcript count. A retry purges zero, so counts do not double.
            const purged = Number(transcriptBuffer?.purgeSession?.(sessionId)) || 0
            if (purged > 0) addCounts.run({ sessionId, entries: 0, frames: 0, transcripts: purged })
        } catch {
            throw new StepError(FAILURE_CODES.BUFFER_PURGE_FAILED)
        }
        try {
            db.transaction(() => {
                let transcripts = 0
                let entries = 0
                if (tableExists(db, 'decisions')) {
                    transcripts = db
                        .prepare('SELECT COUNT(*) AS n FROM decisions WHERE session_id = ? AND transcript IS NOT NULL')
                        .get(sessionId).n
                    if (tableExists(db, 'ingest_seen')) {
                        db.prepare('DELETE FROM ingest_seen WHERE session_id = ?').run(sessionId)
                    }
                    entries = db.prepare('DELETE FROM decisions WHERE session_id = ?').run(sessionId).changes
                } else if (tableExists(db, 'ingest_seen')) {
                    db.prepare('DELETE FROM ingest_seen WHERE session_id = ?').run(sessionId)
                }
                addCounts.run({ sessionId, entries, frames: 0, transcripts })
            })()
        } catch {
            throw new StepError(FAILURE_CODES.LOG_DELETE_FAILED)
        }
        try {
            if (tableExists(db, 'sessions')) {
                db.prepare('UPDATE sessions SET erased_at = COALESCE(erased_at, ?) WHERE session_id = ?').run(
                    iso(),
                    sessionId
                )
            }
            complete.run(iso(), sessionId)
        } catch {
            throw new StepError(FAILURE_CODES.SESSION_MARK_FAILED)
        }
    }

    /**
     * @returns {{ status: 'open'|'complete', failureCode: string|null, sessionId: string,
     *             entriesDeleted: number, framesDeleted: number, transcriptsDeleted: number }}
     */
    function eraseSession({ sessionId }) {
        if (typeof sessionId !== 'string' || !(UUID_V4.test(sessionId) || UUID_ANY.test(sessionId))) {
            throw new Error('invalid session id')
        }
        const id = sessionId.toLowerCase()
        insertOpen.run(id, iso())
        if (getRow.get(id).status !== 'complete') {
            try {
                run(id)
            } catch (err) {
                setFailure.run(err instanceof StepError ? err.code : FAILURE_CODES.LOG_DELETE_FAILED, id)
            }
        }
        const row = getRow.get(id)
        return {
            sessionId: id,
            status: row.status,
            failureCode: row.failure_code,
            entriesDeleted: row.entries_deleted,
            framesDeleted: row.frames_deleted,
            transcriptsDeleted: row.transcripts_deleted,
        }
    }

    /** Retries every open request. Run at startup, on session close and with each sweep. */
    function retryOpenErasures() {
        return openIds.all().map(({ session_id: sessionId }) => eraseSession({ sessionId }))
    }

    return { eraseSession, retryOpenErasures }
}

/** Functional form matching the design signature. */
export async function eraseSession({ db, frameStore, transcriptBuffer, sessionId, clock, framesDir, fs }) {
    return createErasure({ db, frameStore, transcriptBuffer, framesDir, fs, clock }).eraseSession({ sessionId })
}
