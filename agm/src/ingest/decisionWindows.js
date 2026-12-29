// Ordering and late-segment handling for decision windows (Requirements 24.5, 24.6).
//
// An evaluation at time T closes everything before watermark = T - settleSec.
// A segment whose adjusted start is at or after the watermark is inserted in start
// order and is delivered by the next evaluation, even when it starts earlier than
// segments already pending. A segment before the watermark is late: the caller
// writes a `transcript_late` row (times only), and the segment is buffered for no
// decision and never classified.

/**
 * Insert `seg` into `list` ordered by `start`; equal starts keep arrival order.
 * @returns {number} the index used
 */
export function insertByStart(list, seg) {
    let i = list.length
    while (i > 0 && list[i - 1].start > seg.start) i--
    list.splice(i, 0, seg)
    return i
}

/**
 * @param {{ settleSec: number }} opts
 */
export function createDecisionWindows({ settleSec }) {
    const settleMs = (Number.isFinite(settleSec) && settleSec > 0 ? settleSec : 0) * 1000
    let watermarkMs = -Infinity
    /** @type {Array<{start:number,end:number}>} */
    const pending = []

    return {
        /** Current watermark in adjusted ms (-Infinity before the first evaluation). */
        watermark() { return watermarkMs },

        /**
         * Offer a clock-adjusted segment ({start,end} in ms).
         * @returns {{ late:false } | { late:true, watermark:number, start:number, end:number }}
         *   For a late segment the caller writes `transcript_late` using start and end only.
         */
        admit(seg) {
            if (seg.start < watermarkMs) {
                return { late: true, watermark: watermarkMs, start: seg.start, end: seg.end }
            }
            insertByStart(pending, seg)
            return { late: false }
        },

        /**
         * Evaluate at adjusted time `nowMs`: closes everything before nowMs - settleSec
         * and returns the pending segments in start order. The watermark never moves back.
         */
        evaluate(nowMs) {
            const w = nowMs - settleMs
            if (w > watermarkMs) watermarkMs = w
            return pending.splice(0, pending.length)
        },
    }
}
