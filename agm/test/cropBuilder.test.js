import test from 'node:test'
import assert from 'node:assert/strict'
import { createCropBuilder, createMaskedExtractor } from '../src/region/cropBuilder.js'
import { loadSharp } from '../src/region/imaging.js'

const regions = [
    { id: 'a', tickItem: 'ta', rect: { x: 0, y: 0, w: 0.5, h: 0.5 } },
    { id: 'b', tickItem: 'tb', rect: { x: 0, y: 0, w: 0.5, h: 0.5 } },
    { id: 'c', rect: { x: 0, y: 0, w: 0.5, h: 0.5 } },
]
const extract = async (_bytes, region) => Buffer.from(`crop-${region.id}`)
const forward = [
    { region: 'a', reason: 'transcript_evidence' },
    { region: 'b', reason: 'both' },
    { region: 'c', reason: 'region_change' },
]

test('orders by reason, bounds by maxCrops and labels crops', async () => {
    const b = createCropBuilder({ maxCrops: 2, extract })
    const crops = await b.buildCrops(Buffer.from('x'), forward, regions)
    assert.deepEqual(crops.map((c) => [c.region, c.reason, c.tickItem]), [
        ['b', 'both', 'tb'],
        ['c', 'region_change', undefined],
    ])
    assert.ok(crops.every((c) => c.mime === 'image/jpeg' && Buffer.isBuffer(c.bytes)))
    assert.deepEqual(Object.keys(crops[0]).sort(), ['bytes', 'id', 'mime', 'reason', 'region', 'tickItem'])
})

test('faceBlur drops a crop whose blur fails and keeps the blurred bytes of the rest', async () => {
    const failures = []
    const b = createCropBuilder({
        maxCrops: 4,
        faceBlur: true,
        extract,
        onFailure: (i) => failures.push(i),
        blur: {
            provider: {
                detect: async (f) => {
                    if (f.bytes.toString() === 'crop-b') throw new Error('boom')
                    return []
                },
            },
            applyBlur: async (bytes) => Buffer.concat([Buffer.from('blur:'), bytes]),
        },
    })
    const crops = await b.buildCrops(Buffer.from('x'), forward, regions)
    assert.deepEqual(crops.map((c) => c.region), ['c', 'a'])
    assert.equal(crops[0].bytes.toString(), 'blur:crop-c')
    assert.deepEqual(failures, [{ region: 'b', stage: 'blur' }])
})

test('faceBlur without a provider sends nothing', async () => {
    const b = createCropBuilder({ maxCrops: 4, faceBlur: true, extract })
    assert.deepEqual(await b.buildCrops(Buffer.from('x'), forward, regions), [])
})

test('masked extractor greys pixels outside a polygon', async (t) => {
    let sharp
    try { sharp = await loadSharp() } catch { return t.skip('sharp not installed') }
    const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer()
    const jpg = await createMaskedExtractor({ sharp })(png, { polygon: [[0, 0], [1, 0], [0, 1]] })
    const { data, info } = await sharp(jpg).raw().toBuffer({ resolveWithObject: true })
    const last = (info.width * info.height - 1) * info.channels
    assert.ok(Math.abs(data[last] - 128) < 12 && Math.abs(data[last + 1] - 128) < 12)
    assert.ok(data[0] > 200 && data[1] < 60)
})
