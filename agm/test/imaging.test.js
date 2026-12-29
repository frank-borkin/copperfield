import test from 'node:test'
import assert from 'node:assert/strict'
import { regionBox, regionMask, lumaOf, createImaging, loadSharp } from '../src/region/imaging.js'

test('regionBox covers the polygon bounds and stays inside the image', () => {
    const b = regionBox({ polygon: [[0.1, 0.2], [0.5, 0.2], [0.3, 1]] }, 100, 50)
    assert.deepEqual(b, { left: 10, top: 10, width: 40, height: 40 })
    const tiny = regionBox({ rect: { x: 1, y: 1, w: 0, h: 0 } }, 10, 10)
    assert.deepEqual(tiny, { left: 9, top: 9, width: 1, height: 1 })
})

test('regionMask is all ones for a rect and excludes the outside of a polygon', () => {
    const rect = { rect: { x: 0, y: 0, w: 1, h: 1 } }
    assert.ok(regionMask(rect, { left: 0, top: 0, width: 8, height: 8 }, 8, 8, 8, 8).every((v) => v === 1))
    const tri = { polygon: [[0, 0], [1, 0], [0, 1]] }
    const m = regionMask(tri, { left: 0, top: 0, width: 8, height: 8 }, 8, 8, 8, 8)
    assert.equal(m[0], 1)
    assert.equal(m[63], 0)
})

test('lumaOf uses BT.601 weights', () => {
    assert.deepEqual([...lumaOf(Uint8Array.of(255, 255, 255, 0, 0, 0), 2)], [255, 0])
})

test('regionCanvas greys pixels outside a polygon (injected sharp-free path)', async (t) => {
    let sharp
    try { sharp = await loadSharp() } catch { return t.skip('sharp not installed') }
    const img = createImaging({ sharp })
    const png = await sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer()
    const frame = await img.decodeFrame(png)
    assert.equal(frame.w, 200)
    const c = await img.regionCanvas(frame, { polygon: [[0, 0], [1, 0], [0, 1]] })
    assert.ok(c.w <= 64 && c.h <= 64)
    const last = c.w * c.h - 1
    assert.equal(c.mask[last], 0)
    assert.equal(c.rgb[last * 3], 128)
    assert.equal(c.rgb[0], 255)
    const crop = await img.extractCrop(png, { rect: { x: 0, y: 0, w: 0.5, h: 0.5 } })
    assert.equal((await sharp(crop).metadata()).width, 100)
})

test('decodeFrame rejects clearly when sharp is unavailable', async (t) => {
    try { await loadSharp(); return t.skip('sharp installed') } catch { /* expected */ }
    await assert.rejects(createImaging().decodeFrame(Buffer.alloc(4)), /no image library/)
})
