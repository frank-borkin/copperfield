// Pure per-person head-touch evaluation. No I/O, no clock, no state.
// Keypoints are read here and never returned or stored.

const HEAD_LANDMARKS = ['nose', 'left_eye', 'right_eye', 'left_ear', 'right_ear']
const WRISTS = ['left_wrist', 'right_wrist']
const MIN_HEAD_LANDMARKS = 3

function confident(kp, min) {
    return (
        kp != null &&
        Number.isFinite(kp.x) &&
        Number.isFinite(kp.y) &&
        Number.isFinite(kp.c) &&
        kp.c >= min
    )
}

/**
 * @param {{ keypoints?: Record<string, {x:number,y:number,c:number}> }} person
 * @param {{ keypointConfidence: number, headProximity: number }} cfg
 * @returns {boolean} true when this person has a hand at the head under cfg
 */
export function handAtHead(person, cfg) {
    const kps = person?.keypoints
    if (!kps) return false
    const min = cfg.keypointConfidence

    const head = HEAD_LANDMARKS.map((n) => kps[n]).filter((k) => confident(k, min))
    if (head.length < MIN_HEAD_LANDMARKS) return false

    const wrists = WRISTS.map((n) => kps[n]).filter((k) => confident(k, min))
    if (wrists.length === 0) return false

    let headSize = 0
    for (let i = 0; i < head.length; i++) {
        for (let j = i + 1; j < head.length; j++) {
            headSize = Math.max(headSize, Math.hypot(head[i].x - head[j].x, head[i].y - head[j].y))
        }
    }
    if (!(headSize > 0)) return false

    const cx = head.reduce((s, k) => s + k.x, 0) / head.length
    const cy = head.reduce((s, k) => s + k.y, 0) / head.length
    const limit = cfg.headProximity * headSize
    return wrists.some((w) => Math.hypot(w.x - cx, w.y - cy) <= limit)
}
