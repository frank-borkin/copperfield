import { UUID_V4 } from './sessions.js'

/**
 * Decision_Log (Requirements 9.1 to 9.4, 15.3, 15.5, 15.6, 18.6, 20.8, 22.5).
 *
 * Persistent SQLite table `decisions`. Writes are synchronous, so a row exists before the
 * caller emits the matching socket event. `transcript` and `rationale` pass through the
 * redactor again before the INSERT, and configured secrets are scrubbed from every text field.
 */

const DAY_MS = 86_400_000

// Kinds that may be written with an explicit null session id.
export const NULL_SESSION_KINDS = new Set([
    'startup',
    'refusal',
    'resync_failed',
    'disabled',
    'unsynced',
    'connected',
    'disconnected',
    'connection_lost',
    'connection_failed',
    'reconnected',
    'calibration_saved',
])

// Ingestion and audio kinds and their fixed reason_category vocabulary (design: decisionLog.js).
// An empty set means the kind carries no reason_category.
export const INGEST_REASON_CATEGORIES = {
    transcript_malformed: new Set([
        'not_json',
        'not_object',
        'missing_field',
        'wrong_type',
        'end_before_start',
        'oversize',
        'partial_timeout',
    ]),
    transcript_late: new Set(['window_closed']),
    transcript_clock: new Set(['future_timestamp', 'offset_uncertain']),
    transcript_stale: new Set(),
    transcript_recovered: new Set(),
    ingest_failure: new Set([
        'folder_unavailable',
        'outside_root',
        'read_error',
        'checkpoint_unreadable',
        'rate_limited',
    ]),
    segment_excluded: new Set(['playback_window', 'track_match', 'device_tag']),
    segment_low_confidence: new Set([
        'partial_overlap',
        'partial_track_match',
        'tag_conflict',
        'clock_uncertain',
        'echo_uncertain',
        'no_comparison_text',
        'undeterminable',
    ]),
    playback_untimed: new Set(),
    echo_suppressed: new Set(['repeats_audio_clue']),
}

export const INGEST_KINDS = new Set(Object.keys(INGEST_REASON_CATEGORIES))

// Ingestion kinds that may store a (redacted) transcript. Every other ingestion kind carries no text.
export const INGEST_TRANSCRIPT_KINDS = new Set(['segment_excluded', 'segment_low_confidence', 'echo_suppressed'])

// Gesture and region kinds. `field` names the vocabulary column the design assigns to the kind
// (`reasonCategory` or `outcome`); null means the kind carries neither.
export const GESTURE_REGION_VOCABULARY = {
    gesture_request: {
        field: 'outcome',
        values: new Set([
            'sent',
            'deferred',
            'deferred_sent',
            'expired',
            'answered_by_gm',
            'answered_by_agm',
            'paused',
            'blocked',
            'no_clue_available',
            'coalesced',
        ]),
    },
    gesture_state: {
        field: 'reasonCategory',
        values: new Set(['started', 'no_camera_url', 'camera_lost', 'restarted', 'pose_load_failed']),
    },
    region_state: {
        field: 'reasonCategory',
        values: new Set([
            'calibration_loaded',
            'no_calibration',
            'calibration_invalid',
            'missing_required_tick_item',
            'stale_calibration',
            'text_only',
            'full_frames_enabled',
        ]),
    },
    region_forward: {
        field: 'reasonCategory',
        values: new Set(['region_change', 'transcript_evidence', 'both']),
    },
    region_tick: {
        field: 'outcome',
        values: new Set(['confirmed', 'suppressed_reversed', 'suppressed_ticked', 'suppressed_gate']),
    },
    region_occlusion: { field: 'reasonCategory', values: new Set(['prolonged']) },
    region_drift: {
        field: 'reasonCategory',
        values: new Set(['detected', 'cleared_auto', 'cleared_recalibrated', 'override']),
    },
    calibration_saved: { field: null, values: new Set() },
}

export const GESTURE_REGION_KINDS = new Set(Object.keys(GESTURE_REGION_VOCABULARY))

export const REQUEST_SOURCES = new Set(['voice', 'gesture'])

// The only entry fields a gesture_request row may set (Requirements 9.7, 29.6).
const GESTURE_REQUEST_FIELDS = new Set([
    'kind',
    'ts',
    'instance',
    'sessionId',
    'peopleDetected',
    'peopleAtHead',
    'requestSource',
    'requestId',
    'outcome',
    'mode',
    'visionEnabled',
    'audioExclusion',
])

// Columns added after the first release, added to existing databases when missing.
const ADDED_COLUMNS = [
    ['audio_exclusion', 'INTEGER NOT NULL DEFAULT 0'],
    ['seg_start', 'TEXT'],
    ['seg_end', 'TEXT'],
    ['reason_category', 'TEXT'],
    ['track_title', 'TEXT'],
    ['window_ref', 'TEXT'],
    ['source_log', 'TEXT'],
    ['line_offset', 'INTEGER'],
    ['audio_path', 'TEXT'],
    ['request_source', 'TEXT'],
    ['request_id', 'TEXT'],
    ['people_detected', 'INTEGER'],
    ['people_at_head', 'INTEGER'],
    ['outcome', 'TEXT'],
    ['region', 'TEXT'],
    ['region_version', 'INTEGER'],
    ['operator', 'TEXT'],
]

const COLUMNS = [
    'ts',
    'session_id',
    'instance',
    'kind',
    'action',
    'item',
    'text',
    'frame_ids',
    'transcript',
    'rationale',
    'reason',
    'provider_info',
    'mode',
    'vision_enabled',
    'audio_exclusion',
    'seg_start',
    'seg_end',
    'reason_category',
    'track_title',
    'window_ref',
    'source_log',
    'line_offset',
    'audio_path',
    'transcript_expires_at',
    'expires_at',
    'request_source',
    'request_id',
    'people_detected',
    'people_at_head',
    'outcome',
    'region',
    'region_version',
    'operator',
]

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        session_id TEXT,
        instance INTEGER,
        kind TEXT NOT NULL,
        action TEXT,
        item TEXT,
        text TEXT,
        frame_ids TEXT,
        transcript TEXT,
        rationale TEXT,
        reason TEXT,
        provider_info TEXT,
        mode TEXT NOT NULL,
        vision_enabled INTEGER NOT NULL,
        audio_exclusion INTEGER NOT NULL DEFAULT 0,
        seg_start TEXT,
        seg_end TEXT,
        reason_category TEXT,
        track_title TEXT,
        window_ref TEXT,
        source_log TEXT,
        line_offset INTEGER,
        audio_path TEXT,
        transcript_expires_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        request_source TEXT,
        request_id TEXT,
        people_detected INTEGER,
        people_at_head INTEGER,
        outcome TEXT,
        region TEXT,
        region_version INTEGER,
        operator TEXT
    );
    CREATE INDEX IF NOT EXISTS decisions_instance_ts ON decisions (instance, ts, id);
    CREATE INDEX IF NOT EXISTS decisions_session ON decisions (session_id);
    CREATE INDEX IF NOT EXISTS decisions_expires ON decisions (expires_at);
`

function toIso(value) {
    if (value instanceof Date) return value.toISOString()
    if (typeof value === 'number') return new Date(value).toISOString()
    if (typeof value === 'string') {
        const ms = Date.parse(value)
        if (Number.isNaN(ms)) throw new Error('invalid timestamp')
        return new Date(ms).toISOString()
    }
    throw new Error('invalid timestamp')
}

function toJson(value) {
    return value === undefined || value === null ? null : JSON.stringify(value)
}

function parseJson(text) {
    if (text === null || text === undefined) return null
    try {
        return JSON.parse(text)
    } catch {
        return null
    }
}

function validateGestureRegion(entry) {
    const kind = entry.kind
    const spec = GESTURE_REGION_VOCABULARY[kind]

    if (spec) {
        if (spec.field === null) {
            if (entry.reasonCategory != null || entry.outcome != null) {
                throw new Error(`kind '${kind}' takes no reasonCategory or outcome`)
            }
        } else {
            const other = spec.field === 'outcome' ? 'reasonCategory' : 'outcome'
            if (entry[other] != null) throw new Error(`kind '${kind}' takes no ${other}`)
            if (entry[spec.field] == null || !spec.values.has(entry[spec.field])) {
                throw new Error(`invalid or missing ${spec.field} for kind '${kind}'`)
            }
        }
    } else if (entry.outcome != null) {
        throw new Error(`kind '${kind}' takes no outcome`)
    }

    if (kind === 'gesture_request') {
        for (const [key, value] of Object.entries(entry)) {
            if (value === undefined || value === null) continue
            if (!GESTURE_REQUEST_FIELDS.has(key)) {
                throw new Error(`gesture_request rows may not set '${key}'`)
            }
        }
        if (entry.requestSource !== 'gesture') throw new Error("gesture_request needs requestSource 'gesture'")
        if (typeof entry.requestId !== 'string' || !UUID_V4.test(entry.requestId)) {
            throw new Error('gesture_request needs a UUID requestId')
        }
        for (const key of ['peopleDetected', 'peopleAtHead']) {
            if (!Number.isInteger(entry[key]) || entry[key] < 0) {
                throw new Error(`gesture_request needs a non-negative integer ${key}`)
            }
        }
    } else if (entry.peopleDetected != null || entry.peopleAtHead != null) {
        throw new Error('people counts are only written on gesture_request rows')
    }

    if (entry.requestSource != null) {
        if (!REQUEST_SOURCES.has(entry.requestSource)) throw new Error('invalid requestSource')
        if (kind !== 'gesture_request' && kind !== 'action') {
            throw new Error(`kind '${kind}' takes no requestSource`)
        }
    }

    if (entry.operator != null) {
        const allowed =
            kind === 'calibration_saved' || (kind === 'region_drift' && entry.reasonCategory === 'override')
        if (!allowed) throw new Error(`kind '${kind}' takes no operator`)
    }
    if (kind === 'calibration_saved') {
        if (entry.sessionId !== null) throw new Error('calibration_saved is written with a null session id')
    }
}

function nullable(value) {
    return value === undefined ? null : value
}

/**
 * @param {Object} opts
 * @param {import('better-sqlite3').Database} opts.db
 * @param {{ redact(text: string): { text: string } }} [opts.redactor]  applied to transcript and rationale
 * @param {number} opts.logRetentionDays
 * @param {number} opts.transcriptRetentionDays
 * @param {'cloud'|'local'} [opts.mode]
 * @param {'vision'|'text-only'} [opts.decisionMode]
 * @param {string[]} [opts.secrets]              strings scrubbed from every stored text field
 * @param {(() => number) | { now: () => number }} [opts.clock]  epoch milliseconds
 */
export function createDecisionLog({
    db,
    redactor,
    logRetentionDays,
    transcriptRetentionDays,
    mode = 'cloud',
    decisionMode = 'vision',
    secrets = [],
    clock,
}) {
    for (const [name, v] of [
        ['logRetentionDays', logRetentionDays],
        ['transcriptRetentionDays', transcriptRetentionDays],
    ]) {
        if (!Number.isFinite(v) || v < 0) throw new Error(`${name} must be a non-negative number`)
    }
    const now = typeof clock === 'function' ? clock : clock?.now ? () => clock.now() : () => Date.now()
    const secretList = secrets.filter((s) => typeof s === 'string' && s.length > 0)

    db.exec(SCHEMA)
    const existing = new Set(db.prepare('PRAGMA table_info(decisions)').all().map((c) => c.name))
    for (const [name, def] of ADDED_COLUMNS) {
        if (!existing.has(name)) db.exec(`ALTER TABLE decisions ADD COLUMN ${name} ${def}`)
    }

    const insert = db.prepare(
        `INSERT INTO decisions (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((c) => '@' + c).join(', ')})`
    )
    const selectRange = db.prepare(
        `SELECT * FROM decisions WHERE instance = @instance AND ts >= @from AND ts <= @to ORDER BY ts, id`
    )
    const clearTranscripts = db.prepare(
        `UPDATE decisions SET transcript = NULL WHERE transcript IS NOT NULL AND transcript_expires_at <= ?`
    )
    const deleteExpired = db.prepare('DELETE FROM decisions WHERE expires_at <= ?')

    function scrub(text) {
        if (text === null || text === undefined) return null
        let out = String(text)
        for (const s of secretList) out = out.split(s).join('[REDACTED]')
        return out
    }

    function redact(text) {
        if (text === null) return null
        return redactor ? redactor.redact(text).text : text
    }

    function hydrate(row) {
        return {
            ...row,
            frame_ids: parseJson(row.frame_ids) ?? [],
            window_ref: parseJson(row.window_ref),
            vision_enabled: row.vision_enabled,
        }
    }

    return {
        /**
         * Write one entry and return its row id. `entry.sessionId` is mandatory: pass a UUID, or an
         * explicit null for the kinds in NULL_SESSION_KINDS (Requirement 18.6).
         * @param {Object} entry camelCase fields matching the column names (sessionId, frameIds, ...)
         */
        write(entry) {
            if (!entry || typeof entry.kind !== 'string' || entry.kind === '') {
                throw new Error('decision entry needs a kind')
            }
            if (entry.sessionId === undefined) throw new Error('sessionId is required (null only for allowed kinds)')
            if (entry.sessionId === null) {
                if (!NULL_SESSION_KINDS.has(entry.kind)) {
                    throw new Error(`kind '${entry.kind}' needs a session id`)
                }
            } else if (typeof entry.sessionId !== 'string' || !UUID_V4.test(entry.sessionId)) {
                throw new Error('invalid session id')
            }

            const isIngest = INGEST_KINDS.has(entry.kind)
            if (isIngest) {
                const allowed = INGEST_REASON_CATEGORIES[entry.kind]
                if (entry.reasonCategory == null) {
                    if (allowed.size > 0) throw new Error(`kind '${entry.kind}' needs a reasonCategory`)
                } else if (!allowed.has(entry.reasonCategory)) {
                    throw new Error(`invalid reasonCategory for kind '${entry.kind}'`)
                }
            }
            validateGestureRegion(entry)
            const keepTranscript = !isIngest || INGEST_TRANSCRIPT_KINDS.has(entry.kind)

            const tsMs = entry.ts === undefined ? now() : Date.parse(toIso(entry.ts))
            const transcript =
                entry.transcript == null || !keepTranscript ? null : redact(scrub(entry.transcript))
            const rationale = entry.rationale == null ? null : redact(scrub(entry.rationale))
            const visionEnabled = entry.visionEnabled ?? decisionMode === 'vision'

            const row = {
                ts: new Date(tsMs).toISOString(),
                session_id: entry.sessionId === null ? null : entry.sessionId.toLowerCase(),
                instance: nullable(entry.instance),
                kind: entry.kind,
                action: nullable(entry.action),
                item: nullable(entry.item),
                text: entry.text == null || (isIngest && !keepTranscript) ? null : scrub(entry.text),
                frame_ids: toJson(entry.frameIds),
                transcript,
                rationale,
                reason: entry.reason == null ? null : scrub(entry.reason),
                provider_info: entry.providerInfo == null ? null : scrub(
                    typeof entry.providerInfo === 'string' ? entry.providerInfo : JSON.stringify(entry.providerInfo)
                ),
                mode: entry.mode ?? mode,
                vision_enabled: visionEnabled ? 1 : 0,
                audio_exclusion: entry.audioExclusion ? 1 : 0,
                seg_start: entry.segStart == null ? null : toIso(entry.segStart),
                seg_end: entry.segEnd == null ? null : toIso(entry.segEnd),
                reason_category: nullable(entry.reasonCategory),
                track_title: nullable(entry.trackTitle),
                window_ref: toJson(entry.windowRef),
                source_log: nullable(entry.sourceLog),
                line_offset: nullable(entry.lineOffset),
                audio_path: nullable(entry.audioPath),
                transcript_expires_at: new Date(tsMs + transcriptRetentionDays * DAY_MS).toISOString(),
                expires_at: new Date(tsMs + logRetentionDays * DAY_MS).toISOString(),
                request_source: nullable(entry.requestSource),
                request_id: nullable(entry.requestId),
                people_detected: nullable(entry.peopleDetected),
                people_at_head: nullable(entry.peopleAtHead),
                outcome: nullable(entry.outcome),
                region: nullable(entry.region),
                region_version: nullable(entry.regionVersion),
                operator: nullable(entry.operator),
            }
            return Number(insert.run(row).lastInsertRowid)
        },

        /**
         * Record the active mode, decision mode and provider kind. In Local_Mode also records the
         * endpoint host (Requirement 20.8).
         */
        writeStartup({ providerKind, endpointHost = null, ts } = {}) {
            const info = { mode, decisionMode, providerKind: providerKind ?? null }
            if (mode === 'local') info.endpointHost = endpointHost
            return this.write({
                kind: 'startup',
                sessionId: null,
                instance: null,
                ts,
                reason: `mode=${mode} decisionMode=${decisionMode}`,
                providerInfo: info,
            })
        },

        /** Entries for an instance in chronological order (Requirement 9.4). */
        read(instance, { from, to } = {}) {
            const rows = selectRange.all({
                instance,
                from: from === undefined ? '0000-01-01T00:00:00.000Z' : toIso(from),
                to: to === undefined ? '9999-12-31T23:59:59.999Z' : toIso(to),
            })
            return rows.map(hydrate)
        },

        /**
         * Null expired transcripts (keeping every other field), then delete expired rows
         * (Requirement 15.6). Returns the counts.
         */
        sweep(at = now()) {
            const iso = toIso(at)
            const transcriptsCleared = clearTranscripts.run(iso).changes
            const deleted = deleteExpired.run(iso).changes
            return { transcriptsCleared, deleted }
        },
    }
}
