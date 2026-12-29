// Personal_Data_Redactor and the in-memory transcript buffer (Requirements 15.1 to 15.4).

const MAX_SEGMENT_CHARS = 2000;

const LETTER = 'A-Za-z\\u00C0-\\u024F';
const POSTCODE = '[A-Z]{1,2}\\d[A-Z\\d]?\\s*\\d[A-Z]{2}';

const EMAIL_SRC = "[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}";
// House number, one to six street/town words, optional comma, then a UK postcode.
const ADDRESS_SRC = `(?<![\\w])\\d{1,4}[A-Za-z]?(?:\\s+[${LETTER}'.-]+,?){1,6}\\s+${POSTCODE}(?![A-Za-z0-9])`;
// UK numbers: 0 + 10 digits, or +44 (optionally followed by (0)) + 10 digits, with spaces, hyphens or brackets.
const PHONE_SRC =
    '(?<![\\w+])(?:\\+44[\\s-]?(?:\\(0\\)[\\s-]?)?\\d(?:[\\s-]?\\d){9}|0(?:[\\s\\-()]?\\d){10})(?!\\d)';
const POSTCODE_SRC = `(?<![A-Za-z0-9])${POSTCODE}(?![A-Za-z0-9])`;

function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

function normalise(s) {
    return String(s).normalize('NFC');
}

/** Split into pieces of at most MAX_SEGMENT_CHARS, preferring to break at whitespace. */
function splitSegment(text) {
    if (text.length <= MAX_SEGMENT_CHARS) return [text];
    const parts = [];
    let i = 0;
    while (i < text.length) {
        let end = Math.min(i + MAX_SEGMENT_CHARS, text.length);
        if (end < text.length) {
            const ws = text.lastIndexOf(' ', end);
            if (ws > i + MAX_SEGMENT_CHARS / 2) end = ws + 1;
        }
        parts.push(text.slice(i, end));
        i = end;
    }
    return parts;
}

/**
 * @param {{enabled?:boolean, names?:string[], extraPatterns?:{type:string, pattern:string, flags?:string}[]}} cfg
 * @returns {{ redact(text: string): { text: string, counts: Object<string,number> } }}
 */
export function createRedactor(cfg = {}) {
    const enabled = cfg.enabled !== false;
    if (!enabled) {
        return { redact: (text) => ({ text, counts: {} }) };
    }

    // Priority order: email, address, phone, postcode, extra patterns, name.
    const alts = [
        { type: 'email', src: EMAIL_SRC },
        { type: 'address', src: ADDRESS_SRC },
        { type: 'phone', src: PHONE_SRC },
        { type: 'postcode', src: POSTCODE_SRC },
    ];
    for (const p of cfg.extraPatterns ?? []) {
        new RegExp(p.pattern, p.flags); // throws on a bad pattern; config validation reports it first
        alts.push({ type: String(p.type).toLowerCase(), src: p.pattern });
    }
    const names = [...new Set((cfg.names ?? []).map((n) => normalise(n).trim()).filter(Boolean))]
        // Longest first so "Anne Marie" wins over "Anne".
        .sort((a, b) => b.length - a.length);
    if (names.length > 0) {
        const body = names.map(escapeRegExp).join('|');
        alts.push({
            type: 'name',
            src: `(?<![${LETTER}0-9_])(?:${body})(?![${LETTER}0-9_])`,
        });
    }

    const combined = new RegExp(alts.map((a, i) => `(?<rdx${i}>${a.src})`).join('|'), 'gi');

    function redactPiece(piece, counts) {
        return piece.replace(combined, (...args) => {
            const groups = args[args.length - 1];
            const whole = args[0];
            if (whole === '') return whole;
            for (let i = 0; i < alts.length; i++) {
                if (groups[`rdx${i}`] !== undefined) {
                    const type = alts[i].type;
                    counts[type] = (counts[type] ?? 0) + 1;
                    return `[${type.toUpperCase()}]`;
                }
            }
            return whole;
        });
    }

    return {
        redact(text) {
            const counts = {};
            const out = splitSegment(normalise(text))
                .map((piece) => redactPiece(piece, counts))
                .join('');
            return { text: out, counts };
        },
    };
}

/**
 * In-memory transcript buffer. `add` redacts before storing. A redactor failure drops the segment and
 * records a `redaction_failure` entry through the log port; unredacted text is never stored.
 *
 * @param {{ redactor: {redact(text:string):{text:string}}, log?: {write(entry:object):void} }} deps
 */
export function createTranscriptBuffer({ redactor, log }) {
    /** @type {object[]} ordered by startMs */
    let segments = [];

    return {
        /**
         * @param {{segmentId:string, sessionId?:string|null, startMs:number, endMs:number, text:string,
         *          class?:'player'|'excluded'|'low_confidence'|'echo', reason?:string,
         *          speaker?:string, channel?:string|number}} segment
         * @returns {boolean} true when stored
         */
        add(segment) {
            let redacted;
            try {
                const result = redactor.redact(segment.text);
                if (typeof result?.text !== 'string') throw new TypeError('redactor returned no text');
                redacted = result.text;
            } catch (err) {
                try {
                    // The entry carries no text, and only the error name, never its message.
                    log?.write({
                        kind: 'redaction_failure',
                        segmentId: segment.segmentId,
                        error: err?.name ?? 'Error',
                    });
                } catch {
                    // A failing log port must not leak or store the segment.
                }
                return false;
            }
            const stored = {
                segmentId: segment.segmentId,
                startMs: segment.startMs,
                endMs: segment.endMs,
                text: redacted,
                class: segment.class ?? 'player',
                reason: segment.reason,
                speaker: segment.speaker,
                channel: segment.channel,
                sessionId: segment.sessionId,
            };
            // Insert after the last segment whose startMs is <= the new one (stable, ordered by startMs).
            let i = segments.length;
            while (i > 0 && segments[i - 1].startMs > stored.startMs) i--;
            segments.splice(i, 0, stored);
            return true;
        },

        /** Player-class segments overlapping [fromMs, toMs]. The only read path for decisions. */
        playerSpeech(fromMs, toMs) {
            return segments.filter((s) => s.class === 'player' && s.endMs >= fromMs && s.startMs <= toMs);
        },

        /** All stored segments in startMs order (redacted text only). */
        all() {
            return segments.slice();
        },

        /**
         * Change the class and reason of a stored segment (continuation reclassification).
         * @returns {object|null} the updated segment, or null when it is not stored
         */
        reclassify(segmentId, cls, reason) {
            const s = segments.find((x) => x.segmentId === segmentId);
            if (!s) return null;
            s.class = cls;
            s.reason = reason;
            return s;
        },
        /** Remove every stored segment of one session (all classes). Returns the number removed. */
        purgeSession(sessionId) {
            const before = segments.length;
            segments = segments.filter((s) => s.sessionId !== sessionId);
            return before - segments.length;
        },

        /** Remove stored segments; called when the session closes. */
        clear() {
            segments = [];
        },
    };
}
