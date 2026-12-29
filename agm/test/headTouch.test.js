import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handAtHead } from '../src/gesture/headTouch.js'

const cfg = { keypointConfidence: 0.5, headProximity: 1.5 }
const kp = (x, y, c = 0.9) => ({ x, y, c })
const person = (over = {}) => ({
    keypoints: {
        nose: kp(100, 100),
        left_eye: kp(90, 90),
        right_eye: kp(110, 90),
        left_wrist: kp(100, 70),
        ...over,
    },
})

test('wrist near head is at head', () => {
    assert.equal(handAtHead(person(), cfg), true)
})

test('wrist far from head is not at head', () => {
    assert.equal(handAtHead(person({ left_wrist: kp(100, 400) }), cfg), false)
})

test('fewer than 3 confident head landmarks fails', () => {
    assert.equal(handAtHead(person({ right_eye: kp(110, 90, 0.1) }), cfg), false)
})

test('no confident wrist fails', () => {
    assert.equal(handAtHead(person({ left_wrist: kp(100, 70, 0.2) }), cfg), false)
})

test('zero head size fails', () => {
    const p = { keypoints: { nose: kp(5, 5), left_eye: kp(5, 5), right_eye: kp(5, 5), left_wrist: kp(5, 5) } }
    assert.equal(handAtHead(p, cfg), false)
})

test('missing keypoints fails', () => {
    assert.equal(handAtHead({ keypoints: {} }, cfg), false)
})
