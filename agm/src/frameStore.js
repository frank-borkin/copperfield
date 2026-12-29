import { mkdirSync, writeFileSync, rmSync, rmdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * Frame store (Requirements 5.4, 5.5, 9.5, 18.6, 19.4, 22.4).
 *
 * Writes JPEGs to `<dir>/<session_id>/<frame_id>.jpg` and keeps an index row in agm.db. The
 * index deliberately has no embedding or template column (Requirement 19.4). The session id is
 * checked against a UUID pattern before it is used in any path.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KINDS = new Set(['frame', 'crop'])

export function isSessionId(value) {
    return typeof value === 'string' && UUID_RE.test(value)
}

/**
 * @param {Object} opts
 * @param {import('better-sqlite3').Database} opts.db
 * @param {string} opts.dir                      root directory, e.g. config/agm-frames
 * @param {number} opts.frameRetentionSec
 * @param {'vision'|'text-only'} [opts.decisionMode]
 * @param {() => number} [opts.clock]            epoch milliseconds
 * @param {() => string} [opts.uuid]
 */
export function createFrameStore({
    db,
    dir,
    frameRetentionSec,
    decisionMode = 'vision',
    clock = Date.now,
    uuid = randomUUID,
}) {
    if (!Number.isFinite(frameRetentionSec) || frameRetentionSec < 0) {
        throw new Error('frameRetentionSec must be a non-negative number')
    }
    db.exec(`
        CREATE TABLE IF NOT EXISTS frames (
            frame_id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            instance INTEGER NOT NULL,
            kind TEXT NOT NULL DEFAULT 'frame',
            region TEXT,
            region_version INTEGER,
            created_at INTEGER NOT NULL,
            sent_to_model INTEGER NOT NULL DEFAULT 0,
            retain_until INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS frames_session ON frames (session_id);
        CREATE INDEX IF NOT EXISTS frames_retain ON frames (retain_until);
    `)

    const insert = db.prepare(
        `INSERT INTO frames (frame_id, session_id, instance, kind, region, region_version,
            created_at, sent_to_model, retain_until)
         VALUES (@frameId, @sessionId, @instance, @kind, @region, @regionVersion,
            @createdAt, @sentToModel, @retainUntil)`
    )
    const getRow = db.prepare('SELECT * FROM frames WHERE frame_id = ?')
    const expired = db.prepare('SELECT frame_id, session_id, kind FROM frames WHERE retain_until <= ?')
    const deleteRow = db.prepare('DELETE FROM frames WHERE frame_id = ?')
    const extend = db.prepare(
        'UPDATE frames SET retain_until = MAX(retain_until, ?) WHERE frame_id = ?'
    )
    const markSent = db.prepare('UPDATE frames SET sent_to_model = 1 WHERE frame_id = ?')

    function sessionDir(sessionId) {
        if (!isSessionId(sessionId)) throw new Error('invalid session id')
        return join(dir, sessionId.toLowerCase())
    }

    function fileFor(sessionId, frameId) {
        return join(sessionDir(sessionId), `${frameId}.jpg`)
    }

    function referencedFrameIds(now) {
        const ids = new Set()
        const hasLog = db
            .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'decisions'")
            .get()
        if (!hasLog) return ids
        const rows = db
            .prepare('SELECT frame_ids FROM decisions WHERE frame_ids IS NOT NULL AND expires_at > ?')
            .all(new Date(now).toISOString())
        for (const { frame_ids: raw } of rows) {
            try {
                const list = JSON.parse(raw)
                if (Array.isArray(list)) for (const id of list) ids.add(id)
            } catch {
                // unreadable list references nothing
            }
        }
        return ids
    }
    return {
        /**
         * Store a JPEG. Returns the frame id, or null in Text_Only_Mode (nothing is written).
         * @param {{sessionId: string, instance: number, bytes: Buffer, kind?: 'frame'|'crop',
         *   region?: string|null, regionVersion?: number|null, sentToModel?: boolean, evidence?: boolean}} frame
         */
        save(frame) {
            if (decisionMode === 'text-only') return null
            const { sessionId, instance, bytes } = frame
            const kind = frame.kind ?? 'frame'
            if (!KINDS.has(kind)) throw new Error('invalid frame kind')
            // A Region_Crop is stored only when it was sent to a model or is the evidence crop
            // of a vision tick-off (Requirement 40.6). Anything else is dropped unwritten.
            if (kind === 'crop' && !frame.sentToModel && !frame.evidence) return null
            if (!Number.isInteger(instance)) throw new Error('invalid instance')
            if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) {
                throw new Error('bytes must be a Buffer')
            }
            const folder = sessionDir(sessionId) // validates the session id
            const frameId = uuid()
            const now = clock()
            mkdirSync(folder, { recursive: true })
            writeFileSync(fileFor(sessionId, frameId), bytes)
            insert.run({
                frameId,
                sessionId: sessionId.toLowerCase(),
                instance,
                kind,
                region: frame.region ?? null,
                regionVersion: frame.regionVersion ?? null,
                createdAt: now,
                sentToModel: frame.sentToModel ? 1 : 0,
                retainUntil: now + frameRetentionSec * 1000,
            })
            return frameId
        },

        get(frameId) {
            return getRow.get(frameId) ?? null
        },

        path(frameId) {
            const row = getRow.get(frameId)
            return row ? fileFor(row.session_id, row.frame_id) : null
        },

        markSentToModel(frameId) {
            markSent.run(frameId)
        },

        /**
         * Keep frames at least until `untilMs`. Used when a Decision_Log entry references them
         * (Requirement 9.5), so a frame lives as long as the longest-lived entry that cites it.
         */
        extendRetention(frameIds, untilMs) {
            for (const id of frameIds) extend.run(untilMs, id)
        },

        /** Delete frames whose retention has expired. Returns the number deleted. */
        sweep(now = clock()) {
            let deleted = 0
            const referenced = referencedFrameIds(now)
            for (const row of expired.all(now)) {
                // A crop cited by an unexpired Decision_Log entry stays (Requirement 40.6).
                if (row.kind === 'crop' && referenced.has(row.frame_id)) continue
                // File first, index row second, so a failure leaves enough to retry.
                rmSync(fileFor(row.session_id, row.frame_id), { force: true })
                deleteRow.run(row.frame_id)
                deleted++
            }
            // Drop session directories that are now empty.
            let entries = []
            try {
                entries = readdirSync(dir)
            } catch {
                return deleted
            }
            for (const name of entries) {
                if (!isSessionId(name)) continue
                try {
                    rmdirSync(join(dir, name)) // fails if not empty
                } catch {
                    // not empty, leave it
                }
            }
            return deleted
        },
    }
}
