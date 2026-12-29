/**
 * Helpers between a JPEG and the pose worker (Requirements 29.3, 29.5). Everything is in memory.
 * The pose estimators need the frame's pixel size, which the ffmpeg pipe does not carry, so it is
 * read from the JPEG header here.
 */

const SOF_MARKERS = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
    0xcf,
])

/** @returns {{width:number, height:number}|null} pixel size from the first SOF segment, or null */
export function jpegSize(bytes) {
    if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8)
        return null
    let i = 2
    while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) {
            i += 1
            continue
        }
        const marker = bytes[i + 1]
        if (marker === 0xff) {
            i += 1
            continue
        }
        if (
            marker === 0xd8 ||
            marker === 0x01 ||
            (marker >= 0xd0 && marker <= 0xd7)
        ) {
            i += 2
            continue
        }
        const length = (bytes[i + 2] << 8) | bytes[i + 3]
        if (SOF_MARKERS.has(marker)) {
            const height = (bytes[i + 5] << 8) | bytes[i + 6]
            const width = (bytes[i + 7] << 8) | bytes[i + 8]
            return width > 0 && height > 0 ? { width, height } : null
        }
        if (length < 2) return null
        i += 2 + length
    }
    return null
}

/**
 * Wrap a pose worker so `countGesture` and `personBoxes` accept `{ jpeg }` frames alone.
 * A frame whose size cannot be read is rejected, so no gesture is inferred from it.
 * @param {{load: Function, countGesture: Function, personBoxes?: Function, close: Function}} worker
 */
export function withFrameSize(worker) {
    const sized = (frame) => {
        if (Number.isFinite(frame?.width) && Number.isFinite(frame?.height))
            return frame
        const size = jpegSize(frame?.jpeg)
        if (!size) throw new Error('unreadable frame size')
        return { ...frame, ...size }
    }
    return {
        load: () => worker.load(),
        countGesture: (frame, cfg) => worker.countGesture(sized(frame), cfg),
        personBoxes: (frame) => worker.personBoxes(sized(frame)),
        close: () => worker.close(),
    }
}

/**
 * Person boxes of one JPEG in frame-normalised coordinates, or null when no detector is available
 * or it fails.
 * @param {() => ({personBoxes: Function}|null)} getWorker
 * @returns {(bytes: Buffer, size?: {width:number,height:number}) => Promise<{x:number,y:number,w:number,h:number}[]|null>}
 */
export function createNormalisedPersonBoxes(getWorker) {
    return async function personBoxes(bytes, size) {
        const worker = getWorker()
        if (!worker) return null
        const dims = size ?? jpegSize(bytes)
        if (!dims) return null
        try {
            const boxes = await worker.personBoxes({
                jpeg: bytes,
                width: dims.width,
                height: dims.height,
            })
            return boxes.map((b) => ({
                x: b.x / dims.width,
                y: b.y / dims.height,
                w: b.w / dims.width,
                h: b.h / dims.height,
            }))
        } catch {
            return null
        }
    }
}
