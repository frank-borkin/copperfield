/**
 * Ingest_Checkpoint persistence (Requirements 24.13, 24.14, 24.15).
 *
 * `ingest_checkpoints` holds file identity and offsets only. `ingest_seen` holds hashed segment
 * identifiers, so de-duplication survives restarts, rotations and replaced files.
 */

/**
 * @typedef {Object} Checkpoint
 * @property {string} logKey
 * @property {string} instance
 * @property {{dev:number, ino:number, headHash:string}} identity
 * @property {number} offset
 * @property {number} partialLen
 * @property {number|null} partialSinceMs
 * @property {boolean} skippingOversize
 * @property {number} malformedCount
 */

/**
 * @typedef {Object} SeenRow
 * @property {string} segmentId
 * @property {number} startMs
 * @property {string|null} [sessionId]
 */

export function ensureCheckpointTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS ingest_checkpoints (
            log_key TEXT PRIMARY KEY,
            instance TEXT NOT NULL,
            dev INTEGER NOT NULL,
            ino INTEGER NOT NULL,
            head_hash TEXT NOT NULL,
            offset INTEGER NOT NULL,
            partial_len INTEGER NOT NULL DEFAULT 0,
            partial_since_ms INTEGER,
            skipping_oversize INTEGER NOT NULL DEFAULT 0,
            malformed_count INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ingest_seen (
            log_key TEXT NOT NULL,
            segment_id TEXT NOT NULL,
            start_ms INTEGER NOT NULL,
            session_id TEXT,
            PRIMARY KEY (log_key, segment_id)
        );
        CREATE INDEX IF NOT EXISTS idx_ingest_seen_start ON ingest_seen (start_ms);
        CREATE INDEX IF NOT EXISTS idx_ingest_seen_session ON ingest_seen (session_id);
    `)
}

const isNonNegInt = (v) => Number.isSafeInteger(v) && v >= 0

function toCheckpoint(row) {
    if (
        !row ||
        typeof row.log_key !== 'string' ||
        typeof row.instance !== 'string' ||
        !isNonNegInt(row.dev) ||
        !isNonNegInt(row.ino) ||
        typeof row.head_hash !== 'string' ||
        !isNonNegInt(row.offset) ||
        !isNonNegInt(row.partial_len) ||
        !(row.partial_since_ms === null || Number.isSafeInteger(row.partial_since_ms)) ||
        !(row.skipping_oversize === 0 || row.skipping_oversize === 1) ||
        !isNonNegInt(row.malformed_count)
    ) {
        return null
    }
    return {
        logKey: row.log_key,
        instance: row.instance,
        identity: { dev: row.dev, ino: row.ino, headHash: row.head_hash },
        offset: row.offset,
        partialLen: row.partial_len,
        partialSinceMs: row.partial_since_ms,
        skippingOversize: row.skipping_oversize === 1,
        malformedCount: row.malformed_count,
    }
}

function validateForCommit(cp) {
    const id = cp?.identity
    if (
        !cp ||
        typeof cp.logKey !== 'string' ||
        !cp.logKey ||
        typeof cp.instance !== 'string' ||
        !id ||
        !isNonNegInt(id.dev) ||
        !isNonNegInt(id.ino) ||
        typeof id.headHash !== 'string' ||
        !isNonNegInt(cp.offset)
    ) {
        throw new TypeError('invalid checkpoint')
    }
}

/**
 * @param {{ db: import('better-sqlite3').Database,
 *           clock?: (() => number) | { now: () => number } }} deps
 */
export function createCheckpointStore({ db, clock }) {
    const now =
        typeof clock === 'function' ? clock : clock && typeof clock.now === 'function' ? () => clock.now() : () => Date.now()
    ensureCheckpointTables(db)

    const getCp = db.prepare('SELECT * FROM ingest_checkpoints WHERE log_key = ?')
    const upsertCp = db.prepare(`
        INSERT INTO ingest_checkpoints
            (log_key, instance, dev, ino, head_hash, offset, partial_len, partial_since_ms,
             skipping_oversize, malformed_count, updated_at)
        VALUES (@logKey, @instance, @dev, @ino, @headHash, @offset, @partialLen, @partialSinceMs,
                @skippingOversize, @malformedCount, @updatedAt)
        ON CONFLICT(log_key) DO UPDATE SET
            instance = excluded.instance, dev = excluded.dev, ino = excluded.ino,
            head_hash = excluded.head_hash, offset = excluded.offset,
            partial_len = excluded.partial_len, partial_since_ms = excluded.partial_since_ms,
            skipping_oversize = excluded.skipping_oversize,
            malformed_count = excluded.malformed_count, updated_at = excluded.updated_at
    `)
    const insertSeen = db.prepare(
        'INSERT OR IGNORE INTO ingest_seen (log_key, segment_id, start_ms, session_id) VALUES (?, ?, ?, ?)'
    )
    const getSeen = db.prepare('SELECT 1 FROM ingest_seen WHERE log_key = ? AND segment_id = ?')
    const pruneSeen = db.prepare('DELETE FROM ingest_seen WHERE start_ms < ?')

    const commitTx = db.transaction((cp, seenRows) => {
        upsertCp.run({
            logKey: cp.logKey,
            instance: cp.instance,
            dev: cp.identity.dev,
            ino: cp.identity.ino,
            headHash: cp.identity.headHash,
            offset: cp.offset,
            partialLen: cp.partialLen ?? 0,
            partialSinceMs: cp.partialSinceMs ?? null,
            skippingOversize: cp.skippingOversize ? 1 : 0,
            malformedCount: cp.malformedCount ?? 0,
            updatedAt: now(),
        })
        for (const row of seenRows) {
            insertSeen.run(cp.logKey, row.segmentId, row.startMs, row.sessionId ?? null)
        }
    })

    return {
        /**
         * @param {string} logKey
         * @returns {{ state: 'ok', cp: Checkpoint } | { state: 'missing', cp: null } | { state: 'unreadable', cp: null }}
         */
        load(logKey) {
            let row
            try {
                row = getCp.get(logKey)
            } catch {
                return { state: 'unreadable', cp: null }
            }
            if (!row) return { state: 'missing', cp: null }
            const cp = toCheckpoint(row)
            return cp ? { state: 'ok', cp } : { state: 'unreadable', cp: null }
        },

        /** Stores the checkpoint and the batch's `ingest_seen` rows in one transaction. */
        commit(cp, seenRows = []) {
            validateForCommit(cp)
            for (const r of seenRows) {
                if (typeof r?.segmentId !== 'string' || !Number.isFinite(r.startMs)) {
                    throw new TypeError('invalid seen row')
                }
            }
            commitTx(cp, seenRows)
        },

        seen(logKey, id) {
            return !!getSeen.get(logKey, id)
        },

        /** Removes `ingest_seen` rows whose start is older than the retention period. Returns the count. */
        prune(nowMs, retentionMs) {
            return pruneSeen.run(nowMs - retentionMs).changes
        },
    }
}
