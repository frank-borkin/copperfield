// Pure recognition state machine for the Head_Touch_Gesture (Requirements 29.4, 30.2 to 30.9, 31.1, 31.5, 31.6).
// The state holds only timestamps and a flag. It keeps no sample list, frame or keypoint.

/** @typedef {{ windowStartMs:number|null, holdStartMs:number|null, lastSampleMs:number|null,
 *              cooldownUntilMs:number|null, needRelease:boolean }} GestureState */
export const initialGestureState = Object.freeze({
    windowStartMs: null,
    holdStartMs: null,
    lastSampleMs: null,
    cooldownUntilMs: null,
    needRelease: false,
})

/** The team size the majority is measured against: the larger of the detected and expected counts. */
export function effectiveTeamSize(detected, expected) {
    return Math.max(detected, expected ?? 0)
}

/** A Gesture_Majority is strictly more than the fraction of the size (Requirement 30.3). */
export function isMajority(atHead, size, fraction) {
    return atHead > fraction * size
}

/** Booking value first, then game, then instance (Requirement 30.9). */
export function resolveExpectedTeamSize({ booking, game, instance } = {}) {
    return booking ?? game ?? instance ?? null
}

/**
 * sample = { tMs, detected, atHead, expectedTeamSize: number|null }
 * cfg uses minVisiblePeople, majorityFraction, holdSec, windowSec, cooldownSec, frameRate.
 * @returns {{ state: GestureState, recognised: null | { tMs:number, detected:number, atHead:number } }}
 */
export function stepGesture(state, sample, cfg) {
    const { tMs, detected, atHead, expectedTeamSize } = sample
    let { windowStartMs, holdStartMs, cooldownUntilMs, needRelease } = state
    const lastSampleMs = state.lastSampleMs
    const next = () => ({ windowStartMs, holdStartMs, lastSampleMs: tMs, cooldownUntilMs, needRelease })

    // 1. Eligibility and majority.
    const eligible = detected >= cfg.minVisiblePeople
    const majority =
        eligible && isMajority(atHead, effectiveTeamSize(detected, expectedTeamSize), cfg.majorityFraction)

    // 2. Release handling. A release counts even during the cooldown.
    if (!majority && needRelease) needRelease = false

    // 3. Cooldown and needRelease.
    if ((cooldownUntilMs !== null && tMs < cooldownUntilMs) || needRelease) {
        windowStartMs = null
        holdStartMs = null
        return { state: next(), recognised: null }
    }

    // 4. Gap break: a stalled pipeline never bridges a gap.
    const maxGapMs = (2.5 / cfg.frameRate) * 1000
    if (lastSampleMs !== null && tMs - lastSampleMs > maxGapMs) {
        windowStartMs = null
        holdStartMs = null
    }

    // 5. Window expiry discards a partial detection.
    if (windowStartMs !== null && tMs - windowStartMs > cfg.windowSec * 1000) {
        windowStartMs = null
        holdStartMs = null
    }

    // 6. Nobody eligible or nobody at head: clear. Otherwise open the window.
    if (!eligible || atHead === 0) {
        windowStartMs = null
        holdStartMs = null
        return { state: next(), recognised: null }
    }
    if (windowStartMs === null) windowStartMs = tMs

    // 7. Hold recognition.
    if (majority) {
        if (holdStartMs === null) holdStartMs = tMs
        if (tMs - holdStartMs >= cfg.holdSec * 1000) {
            cooldownUntilMs = tMs + cfg.cooldownSec * 1000
            needRelease = true
            windowStartMs = null
            holdStartMs = null
            return { state: next(), recognised: { tMs, detected, atHead } }
        }
    } else {
        holdStartMs = null
    }
    return { state: next(), recognised: null }
}
