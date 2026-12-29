/**
 * Input selection, request building and the face-blur stage.
 * Requirements 4.2, 5.2, 5.3, 15.2, 19.4, 22.1, 22.2.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

/**
 * @typedef {{id: string, bytes: Buffer, mime?: 'image/jpeg', capturedAtMs?: number}} CapturedFrame
 * @typedef {{maxFrames: number, maxTranscriptSec: number, everyNthFrame: number}} SelectionRule
 * @typedef {{x: number, y: number, w: number, h: number}} FaceBox
 *
 * Face detection returns bounding boxes only. There is no embedding, template or
 * identity type here (Requirement 19.4).
 * @typedef {Object} FaceBlurProvider
 * @property {(frame: CapturedFrame) => Promise<FaceBox[]>} detect
 */

/**
 * Pick the newest frames, spaced by the rule, and the transcript segments inside the window.
 * Nothing else is included.
 *
 * `frames` may be an array or a function returning one (a frame store read). In
 * text-only mode it is never called or read (Requirement 22.1).
 *
 * @param {CapturedFrame[] | (() => CapturedFrame[])} frames
 * @param {{text: string, startMs: number, endMs: number, class?: string}[]} transcript
 * @param {SelectionRule} rule
 * @param {number} nowMs
 * @param {'vision'|'text-only'} decisionMode
 * @returns {{frames: CapturedFrame[], transcript: {text: string, startMs: number, endMs: number}[]}}
 */
export function selectInputs(frames, transcript, rule, nowMs, decisionMode) {
    const windowStart = nowMs - rule.maxTranscriptSec * 1000
    const selectedTranscript = (transcript ?? [])
        .filter(
            (s) =>
                (s.class === undefined || s.class === 'player') &&
                s.endMs >= windowStart &&
                s.startMs <= nowMs
        )
        .map((s) => ({ text: s.text, startMs: s.startMs, endMs: s.endMs }))
        .sort((a, b) => a.startMs - b.startMs)

    if (decisionMode === 'text-only') {
        return { frames: [], transcript: selectedTranscript }
    }

    const all = typeof frames === 'function' ? frames() : (frames ?? [])
    const step = Math.max(1, Math.floor(rule.everyNthFrame || 1))
    const max = Math.max(0, Math.floor(rule.maxFrames))
    const newestFirst = all
        .filter((f) => f.capturedAtMs === undefined || f.capturedAtMs <= nowMs)
        .slice()
        .sort((a, b) => (b.capturedAtMs ?? 0) - (a.capturedAtMs ?? 0))
    const picked = []
    for (let i = 0; i < newestFirst.length && picked.length < max; i += step) {
        picked.push(newestFirst[i])
    }
    return { frames: picked.reverse(), transcript: selectedTranscript }
}

function validBox(b) {
    return (
        b &&
        [b.x, b.y, b.w, b.h].every((n) => Number.isFinite(n)) &&
        b.w >= 0 &&
        b.h >= 0
    )
}

/**
 * Blur stage. Each frame is detected and blurred; the blurred copy replaces it.
 * If detection or blurring fails, the frame is dropped, never passed on unblurred.
 *
 * @param {CapturedFrame[]} frames
 * @param {{
 *   provider: FaceBlurProvider,
 *   applyBlur: (bytes: Buffer, boxes: FaceBox[]) => Promise<Buffer>,
 *   store?: (blurred: CapturedFrame) => Promise<void> | void,
 *   onFailure?: (frame: CapturedFrame, err: Error) => void,
 * }} deps
 * @returns {Promise<CapturedFrame[]>}
 */
export async function blurFrames(frames, { provider, applyBlur, store, onFailure }) {
    const out = []
    for (const frame of frames) {
        try {
            const raw = await provider.detect(frame)
            if (!Array.isArray(raw) || !raw.every(validBox)) {
                throw new Error('invalid face detection result')
            }
            const boxes = raw.map(({ x, y, w, h }) => ({ x, y, w, h }))
            const bytes = await applyBlur(frame.bytes, boxes)
            if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
                throw new Error('blur produced no image')
            }
            // Only the blurred copy continues; the unblurred frame object is not kept.
            const blurred = { id: frame.id, mime: 'image/jpeg', bytes, capturedAtMs: frame.capturedAtMs }
            if (store) await store(blurred)
            out.push(blurred)
        } catch (err) {
            try {
                onFailure?.({ id: frame.id }, err)
            } catch {
                // reporting must not let the frame through
            }
        }
    }
    return out
}

/**
 * Pick the delimiter for the single untrusted transcript block. Uses the supplied token
 * when it does not occur in any text, otherwise a fresh random one that does not
 * (Requirement 25.8).
 * @param {string|undefined} supplied
 * @param {string[]} texts
 * @returns {string}
 */
export function chooseDelimiter(supplied, texts) {
    const clash = (d) => texts.some((t) => String(t).includes(d))
    if (typeof supplied === 'string' && supplied.length > 0 && !clash(supplied)) {
        return supplied
    }
    for (;;) {
        const d = `AGM-${randomUUID()}`
        if (!clash(d)) return d
    }
}

/**
 * Build the model request. There is no audio, session, booking or player identifier field.
 *
 * @param {{
 *   instance: number,
 *   gameName: string,
 *   tickItems: string[],
 *   tickState: Object<string, boolean>,
 *   selection: {frames: CapturedFrame[], transcript: {text: string, endMs?: number, startMs?: number}[]},
 *   decisionMode: 'vision'|'text-only',
 *   redactor?: {redact(text: string): {text: string}},
 *   redactionEnabled?: boolean,
 *   faceBlur?: boolean,
 *   blur?: {provider: FaceBlurProvider, applyBlur: Function, store?: Function, onFailure?: Function},
 *   recentAudioClue?: boolean,
 *   untrustedDelimiter?: string,
 *   stuckPuzzle?: string|null,
 *   regionCrops?: {id: string, region: string, tickItem?: string, reason: string, mime?: string, bytes: Buffer}[],
 *   imagePolicy?: {crops: boolean, frames: boolean},
 * }} args
 * @returns {Promise<import('./providers/index.js').AssessRequest>}
 */
export async function buildRequest(args) {
    const {
        instance,
        gameName,
        tickItems,
        tickState,
        selection,
        decisionMode,
        redactor,
        redactionEnabled = true,
        faceBlur = false,
        blur,
        recentAudioClue,
        untrustedDelimiter,
        stuckPuzzle,
        regionCrops,
        imagePolicy,
    } = args
    const textOnly = decisionMode === 'text-only'
    // Without a policy the request behaves as before: frames allowed, no crops.
    const allowFrames = !textOnly && (imagePolicy ? imagePolicy.frames === true : true)
    const allowCrops = !textOnly && imagePolicy?.crops === true

    // Redact again immediately before the model call (Requirement 15.2).
    let transcript = []
    for (const s of selection.transcript ?? []) {
        let text = s.text
        if (redactionEnabled) {
            if (!redactor) throw new Error('redactor required when redaction is enabled')
            text = redactor.redact(text).text
        }
        transcript.push({ text, tMs: s.endMs ?? s.startMs ?? 0 })
    }

    let frames = []
    if (allowFrames) {
        frames = selection.frames ?? []
        if (faceBlur) {
            if (!blur) {
                frames = [] // cannot blur, so send nothing
            } else {
                frames = await blurFrames(frames, blur)
            }
        }
    }

    const request = {
        instance,
        gameName,
        tickItems,
        frames: frames.map((f) => ({ id: f.id, mime: 'image/jpeg', bytes: f.bytes })),
        transcript,
        tickState,
        visionEnabled: !textOnly,
    }
    if (allowCrops) {
        // Copy only the labelled fields; crops are already masked and blurred upstream.
        request.regionCrops = (regionCrops ?? []).map((c) => {
            const crop = { id: c.id, region: c.region }
            if (c.tickItem !== undefined) crop.tickItem = c.tickItem
            crop.reason = c.reason
            crop.mime = 'image/jpeg'
            crop.bytes = c.bytes
            return crop
        })
    }
    request.recentAudioClue = recentAudioClue === true
    request.untrustedDelimiter = chooseDelimiter(
        untrustedDelimiter,
        transcript.map((s) => s.text)
    )
    if (stuckPuzzle !== undefined) request.stuckPuzzle = stuckPuzzle
    return request
}

/**
 * Default local FaceBlurProvider. Runs a local detector command in a child process through
 * `spawn` with an argument array (no shell). The frame goes to its stdin and it prints a JSON
 * array of {x,y,w,h} boxes to stdout. No face data leaves the host.
 *
 * @param {{command: string, args?: string[], timeoutMs?: number}} opts
 * @returns {FaceBlurProvider}
 */
export function createLocalFaceBlurProvider({ command, args = [], timeoutMs = 5000 }) {
    return {
        detect(frame) {
            return new Promise((resolve, reject) => {
                const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] })
                const chunks = []
                let settled = false
                const finish = (fn, value) => {
                    if (settled) return
                    settled = true
                    clearTimeout(timer)
                    fn(value)
                }
                const timer = setTimeout(() => {
                    child.kill('SIGKILL')
                    finish(reject, new Error('face detection timed out'))
                }, timeoutMs)
                child.on('error', (e) => finish(reject, e))
                child.stdin.on('error', () => {})
                child.stdout.on('data', (d) => chunks.push(d))
                child.on('close', (code) => {
                    if (code !== 0) return finish(reject, new Error(`face detector exited ${code}`))
                    try {
                        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
                        if (!Array.isArray(parsed) || !parsed.every(validBox)) {
                            throw new Error('invalid face detector output')
                        }
                        finish(
                            resolve,
                            parsed.map(({ x, y, w, h }) => ({ x, y, w, h }))
                        )
                    } catch (e) {
                        finish(reject, e)
                    }
                })
                child.stdin.end(frame.bytes)
            })
        },
    }
}

/**
 * Default blur applicator. Uses `sharp` when installed; otherwise it rejects, so the
 * frame is dropped rather than sent unblurred.
 * @param {Buffer} bytes
 * @param {FaceBox[]} boxes boxes as fractions of the image (0 to 1)
 * @returns {Promise<Buffer>}
 */
export async function applyBlurWithSharp(bytes, boxes) {
    let sharp
    try {
        sharp = (await import('sharp')).default
    } catch {
        throw new Error('no image library available for blur')
    }
    const meta = await sharp(bytes).metadata()
    const W = meta.width
    const H = meta.height
    const overlays = []
    for (const b of boxes) {
        const left = Math.max(0, Math.floor(b.x * W))
        const top = Math.max(0, Math.floor(b.y * H))
        const width = Math.min(W - left, Math.ceil(b.w * W))
        const height = Math.min(H - top, Math.ceil(b.h * H))
        if (width < 1 || height < 1) continue
        const input = await sharp(bytes)
            .extract({ left, top, width, height })
            .blur(Math.max(10, Math.min(width, height) / 4))
            .toBuffer()
        overlays.push({ input, left, top })
    }
    return sharp(bytes).composite(overlays).jpeg().toBuffer()
}
