// Line reader for a mapped Transcript_Log (Requirements 24.1 to 24.4, 24.15 to 24.17, 25.3, 25.5, 25.6).
// All file access goes through the ReadOnlyFs port. Lines stay as bytes until they are complete.
import crypto from 'node:crypto'
import path from 'node:path'
import { resolveMappedLog } from './pathGuard.js'

const CHUNK = 64 * 1024
const HEAD_BYTES = 256
const NL = 0x0a
const CR = 0x0d

// Module-level fallback so the file_too_large alert is raised once per file identity.
const defaultAlerted = new Set()

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

/** Converts a simple glob (`*`, `?`) to an anchored regular expression. */
function globToRegExp(glob) {
    const src = String(glob)
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')
    return new RegExp(`^${src}$`)
}

async function readHead(handle, size) {
    const n = Math.min(size, HEAD_BYTES)
    const buf = Buffer.alloc(n)
    let got = 0
    while (got < n) {
        const r = await handle.read(buf.subarray(got), got, n - got)
        if (r <= 0) break
        got += r
    }
    return buf.subarray(0, got)
}

/**
 * Scans one open file from `state.offset`, reading at most `budget` bytes.
 * Returns the lines, malformed entries and the updated scan state.
 */
async function scan({ handle, size, state, budget, nowMs, limits }) {
    const lines = []
    const malformed = []
    const maxLine = limits.maxLineBytes
    const end = Math.min(size, state.offset + Math.max(0, budget))
    let pos = state.offset
    let skipping = state.skippingOversize
    let cur = [] // buffers of the current unterminated line
    let curLen = 0
    let curStart = pos

    const buf = Buffer.alloc(CHUNK)
    while (pos < end) {
        const want = Math.min(CHUNK, end - pos)
        const got = await handle.read(buf, pos, want)
        if (got <= 0) break
        const chunk = buf.subarray(0, got)
        let i = 0
        while (i < got) {
            const nl = chunk.indexOf(NL, i)
            const segEnd = nl === -1 ? got : nl
            if (skipping) {
                // Discard without buffering until the newline.
                if (nl !== -1) skipping = false
                i = nl === -1 ? got : nl + 1
                if (!skipping) {
                    curStart = pos + i
                    cur = []
                    curLen = 0
                }
                continue
            }
            const piece = chunk.subarray(i, segEnd)
            if (nl === -1) {
                // No newline in this chunk: buffer, or switch to skipping when already too long.
                if (curLen + piece.length > maxLine + 1) {
                    malformed.push({ offset: curStart, reason: 'oversize' })
                    skipping = true
                    cur = []
                    curLen = 0
                } else {
                    cur.push(Buffer.from(piece))
                    curLen += piece.length
                }
                i = got
                continue
            }
            // A complete line.
            let lineBuf = cur.length ? Buffer.concat([...cur, piece]) : Buffer.from(piece)
            if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === CR) lineBuf = lineBuf.subarray(0, -1)
            if (lineBuf.length > maxLine) {
                malformed.push({ offset: curStart, reason: 'oversize' })
            } else if (lineBuf.length > 0) {
                lines.push({ offset: curStart, bytes: lineBuf })
            }
            cur = []
            curLen = 0
            i = nl + 1
            curStart = pos + i
        }
        pos += got
    }

    const atEof = pos >= size
    let offset
    let partialLen = 0
    let partialSinceMs = null
    if (skipping) {
        offset = pos
    } else if (curLen > 0) {
        offset = curStart
        if (atEof) {
            const unchanged = state.partialSinceMs != null && state.partialLen === curLen
            if (unchanged && nowMs - state.partialSinceMs > limits.partialLineTimeoutSec * 1000) {
                malformed.push({ offset: curStart, reason: 'partial_timeout' })
                offset = curStart + curLen
            } else {
                partialLen = curLen
                partialSinceMs = unchanged ? state.partialSinceMs : nowMs
            }
        }
    } else {
        offset = curStart
    }
    const hasTail = partialLen > 0
    return {
        lines,
        malformed,
        offset,
        partialLen,
        partialSinceMs,
        skippingOversize: skipping,
        consumed: Math.max(0, pos - state.offset),
        done: atEof && !hasTail,
    }
}

async function openChecked(fs, realPath) {
    const handle = await fs.openRead(realPath)
    try {
        const [fst, pst] = await Promise.all([handle.fstat(), fs.stat(realPath)])
        if (fst.dev !== pst.dev || fst.ino !== pst.ino) {
            await handle.close()
            return null
        }
        return { handle, st: fst }
    } catch (err) {
        await handle.close()
        throw err
    }
}

async function findRotatedSibling(fs, cfg, realPath, identity) {
    if (!cfg.rotatedGlob) return null
    const dir = path.dirname(realPath)
    const relDir = path.dirname(cfg.rel)
    const re = globToRegExp(cfg.rotatedGlob)
    let names
    try {
        names = await fs.readdir(dir)
    } catch {
        return null
    }
    for (const name of names) {
        if (!re.test(name) || name === path.basename(realPath)) continue
        const rel = relDir === '.' ? name : path.join(relDir, name)
        let r
        try {
            r = await resolveMappedLog(fs, cfg.root, rel)
        } catch {
            continue
        }
        if (!r.ok) continue
        let st
        try {
            st = await fs.stat(r.realPath)
        } catch {
            continue
        }
        if (st.dev === identity.dev && st.ino === identity.ino) return r.realPath
    }
    return null
}

/**
 * Reads the next batch of complete lines.
 *
 * @param {Object} o
 * @param {Object} o.fs   ReadOnlyFs port
 * @param {Object} o.cfg  { root, rel, instance, rotatedGlob?, maxBytesPerPoll, maxLineBytes, maxFileBytes,
 *                          partialLineTimeoutSec, alerted?: Set<string> }
 * @param {Object|null} o.cp  checkpoint, or null when missing or unreadable
 * @param {number} o.nowMs
 * @returns {Promise<{lines:{offset:number,bytes:Buffer}[], malformed:{offset:number,reason:string}[],
 *   cp:Object|null, rotated:boolean, truncated:boolean, checkpointMissing:boolean,
 *   alerts:{type:string, logKey:string}[], failure:string|null}>}
 */
export async function readBatch({ fs, cfg, cp, nowMs }) {
    const logKey = cp?.logKey ?? `${cfg.instance}:${cfg.rel}`
    const out = {
        lines: [],
        malformed: [],
        cp,
        rotated: false,
        truncated: false,
        checkpointMissing: !cp,
        alerts: [],
        failure: null,
    }

    const resolved = await resolveMappedLog(fs, cfg.root, cfg.rel)
    if (!resolved.ok) {
        out.failure = resolved.reason
        return out
    }
    const opened = await openChecked(fs, resolved.realPath)
    if (!opened) {
        out.failure = 'swapped'
        return out
    }

    let budget = cfg.maxBytesPerPoll
    const limits = cfg
    const lineSink = (res, tag) => {
        for (const l of res.lines) out.lines.push(tag ? { ...l, previous: true } : l)
        for (const m of res.malformed) out.malformed.push(m)
        budget -= res.consumed
    }

    try {
        const { handle, st } = opened
        const head = await readHead(handle, st.size)
        const headHash = sha256Hex(head)
        const identity = { dev: st.dev, ino: st.ino, headHash }

        if (st.size > cfg.maxFileBytes) {
            const key = `${logKey}|${st.dev}:${st.ino}`
            const seen = cfg.alerted ?? defaultAlerted
            if (!seen.has(key)) {
                seen.add(key)
                out.alerts.push({ type: 'file_too_large', logKey })
            }
        }

        let state = {
            offset: 0,
            partialLen: 0,
            partialSinceMs: null,
            skippingOversize: false,
        }
        let malformedCount = cp?.malformedCount ?? 0
        let curIdentity = identity

        if (cp) {
            let sameFile = cp.identity.dev === st.dev && cp.identity.ino === st.ino
            if (sameFile && cp.identity.headHash !== headHash) {
                // The head hash covers the first min(size, 256) bytes, so a file that has grown past the
                // checkpointed length changes it. Compare the checkpointed prefix before calling it a replacement.
                const known = cp.offset + cp.partialLen
                // A file smaller than the checkpointed offset with the same dev and ino is a truncation.
                if (st.size < cp.offset) {
                    sameFile = true
                } else {
                    sameFile =
                        known < HEAD_BYTES &&
                        st.size >= known &&
                        sha256Hex(head.subarray(0, known)) === cp.identity.headHash
                }
            }
            if (sameFile) {
                if (st.size < cp.offset) {
                    out.truncated = true
                } else {
                    state = {
                        offset: cp.offset,
                        partialLen: cp.partialLen,
                        partialSinceMs: cp.partialSinceMs,
                        skippingOversize: cp.skippingOversize,
                    }
                }
            } else {
                out.rotated = true
                const oldPath = await findRotatedSibling(fs, cfg, resolved.realPath, cp.identity)
                let oldDone = true
                if (oldPath) {
                    const old = await openChecked(fs, oldPath)
                    if (old) {
                        try {
                            const res = await scan({
                                handle: old.handle,
                                size: old.st.size,
                                state: {
                                    offset: cp.offset,
                                    partialLen: cp.partialLen,
                                    partialSinceMs: cp.partialSinceMs,
                                    skippingOversize: cp.skippingOversize,
                                },
                                budget,
                                nowMs,
                                limits,
                            })
                            lineSink(res, true)
                            malformedCount += res.malformed.length
                            if (!res.done) {
                                // Stay on the previous file; the next poll finds it again by identity.
                                oldDone = false
                                out.cp = {
                                    ...cp,
                                    offset: res.offset,
                                    partialLen: res.partialLen,
                                    partialSinceMs: res.partialSinceMs,
                                    skippingOversize: res.skippingOversize,
                                    malformedCount,
                                }
                            }
                        } finally {
                            await old.handle.close()
                        }
                    }
                }
                if (!oldDone) return out
                // New file starts at offset 0 (also when the old file is gone).
            }
        }

        const res = await scan({ handle, size: st.size, state, budget, nowMs, limits })
        lineSink(res, false)
        malformedCount += res.malformed.length
        out.cp = {
            logKey,
            instance: cfg.instance,
            identity: curIdentity,
            offset: res.offset,
            partialLen: res.partialLen,
            partialSinceMs: res.partialSinceMs,
            skippingOversize: res.skippingOversize,
            malformedCount,
        }
        return out
    } finally {
        await opened.handle.close()
    }
}

/**
 * Segment identifier: first 16 bytes of sha256(room | instance | rawStart | rawEnd | text), as hex.
 * Computed before clock adjustment (Requirement 24.15).
 */
export function segmentIdOf({ room, instance, start, end, text }) {
    return crypto
        .createHash('sha256')
        .update([room, instance, start, end, text].join('|'))
        .digest()
        .subarray(0, 16)
        .toString('hex')
}

/**
 * Applies de-duplication, pre-session and recovery filters to parsed segments.
 *
 * @param {Object} o
 * @param {{segment:Object}[]} o.parsed        valid parse results in file order
 * @param {string} o.room
 * @param {string} o.instance
 * @param {string} o.logKey
 * @param {(logKey:string,id:string)=>boolean} o.seen
 * @param {(ms:number)=>number} o.adjust      clock adjustment
 * @param {number} o.sessionStartMs
 * @param {boolean} [o.recovering]            checkpoint was missing or unreadable (Requirement 24.16)
 * @param {number|null} [o.lastActionMs]      time of the last AGM action for the instance
 * @param {number} [o.maxAgeMs]
 * @param {number} o.nowMs
 * @param {string|null} [o.sessionId]
 * @returns {{segments:Object[], seenRows:{segmentId:string,startMs:number,sessionId:string|null}[],
 *   preSessionCount:number, duplicateCount:number, droppedCount:number}}
 */
export function prepareSegments(o) {
    const segments = []
    const seenRows = []
    const inBatch = new Set()
    let preSessionCount = 0
    let duplicateCount = 0
    let droppedCount = 0
    for (const { segment } of o.parsed) {
        const segmentId = segmentIdOf({
            room: o.room,
            instance: o.instance,
            start: segment.start,
            end: segment.end,
            text: segment.text,
        })
        if (inBatch.has(segmentId) || o.seen(o.logKey, segmentId)) {
            duplicateCount += 1
            continue
        }
        inBatch.add(segmentId)
        const startMs = o.adjust(Date.parse(segment.start))
        const endMs = o.adjust(Date.parse(segment.end))
        seenRows.push({ segmentId, startMs, sessionId: o.sessionId ?? null })
        if (endMs < o.sessionStartMs) {
            preSessionCount += 1
            continue
        }
        if (o.recovering && o.lastActionMs != null && startMs <= o.lastActionMs) {
            droppedCount += 1
            continue
        }
        const out = { ...segment, segmentId, startMs, endMs }
        if (o.recovering && Number.isFinite(o.maxAgeMs) && o.nowMs - endMs > o.maxAgeMs) out.history = true
        segments.push(out)
    }
    return { segments, seenRows, preSessionCount, duplicateCount, droppedCount }
}
