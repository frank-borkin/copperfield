import test from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { pixelDiffCompare, registerComparator, getComparator } from '../src/region/comparator.js'

const N = 64
const cfg = { pixelDelta: 28 }
const full = new Uint8Array(N * N).fill(1)
const canvas = (fn) => {
    const luma = new Uint8Array(N * N)
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) luma[y * N + x] = fn(x, y)
    return { w: N, h: N, luma, rgb: new Uint8Array(N * N * 3) }
}

test('identical canvases give 0', () => {
    const a = canvas((x, y) => (x * 3 + y * 2) % 100 + 50)
    assert.equal(pixelDiffCompare(a, a, full, cfg).changedFraction, 0)
})

test('empty mask gives 0', () => {
    const a = canvas(() => 10)
    const b = canvas(() => 200)
    assert.equal(pixelDiffCompare(a, b, new Uint8Array(N * N), cfg).changedFraction, 0)
})

test('pixels outside the mask are ignored', () => {
    const a = canvas(() => 100)
    const b = canvas((x) => (x >= 32 ? 250 : 100))
    const mask = new Uint8Array(N * N)
    for (let y = 0; y < N; y++) for (let x = 0; x < 16; x++) mask[y * N + x] = 1
    assert.equal(pixelDiffCompare(a, b, mask, cfg).changedFraction, 0)
})

test('mismatched sizes throw', () => {
    const a = canvas(() => 1)
    assert.throws(() => pixelDiffCompare(a, { ...a, w: 32, h: 32 }, full, cfg))
})

test('default comparator is registered and replaceable', () => {
    assert.equal(getComparator(), pixelDiffCompare)
    const fake = () => ({ changedFraction: 0.5 })
    registerComparator('fake', fake)
    assert.equal(getComparator('fake'), fake)
    assert.throws(() => getComparator('missing'))
})

// Property 106: uniform offsets do not change, a patch altered by more than pixelDelta does.
test('Property 106: uniform offset has no effect; a large patch is detected', () => {
    // **Validates: Requirements 36.1, 36.5**
    fc.assert(
        fc.property(
            fc.integer({ min: 40, max: 120 }),
            fc.integer({ min: -30, max: 30 }),
            fc.integer({ min: 0, max: 30 }),
            fc.integer({ min: 0, max: 30 }),
            fc.integer({ min: 12, max: 30 }),
            (base, offset, px, py, size) => {
                const a = canvas(() => base)
                const shifted = canvas(() => base + offset)
                assert.equal(pixelDiffCompare(a, shifted, full, cfg).changedFraction, 0)

                const inPatch = (x, y) => x >= px && x < px + size && y >= py && y < py + size
                const patched = canvas((x, y) => (inPatch(x, y) ? base + 100 : base))
                const f = pixelDiffCompare(a, patched, full, cfg).changedFraction
                // Interior of the patch must register; mean removal and blur trim the edges.
                const interior = (size - 2) * (size - 2) / (N * N)
                assert.ok(f >= interior * 0.9, `fraction ${f} below ${interior}`)
                assert.ok(f <= ((size + 2) * (size + 2)) / (N * N) + 1e-9)
            }
        ),
        { numRuns: 100 }
    )
})
