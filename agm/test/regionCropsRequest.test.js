import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRequest } from '../src/selection.js'
import { buildMessages } from '../src/providers/prompt.js'

const frame = { id: 'f1', bytes: Buffer.from('frame') }
const crop = {
    id: 'c1',
    region: 'door',
    tickItem: 'Open door',
    reason: 'both',
    mime: 'image/jpeg',
    bytes: Buffer.from('crop'),
    gesture: 'x',
    reference: Buffer.from('ref'),
}
const base = (over) => ({
    instance: 1,
    gameName: 'g',
    tickItems: ['Open door'],
    tickState: {},
    selection: { frames: [frame], transcript: [] },
    decisionMode: 'vision',
    redactionEnabled: false,
    regionCrops: [crop],
    ...over,
})

test('crops only when policy allows crops and not frames', async () => {
    const r = await buildRequest(base({ imagePolicy: { crops: true, frames: false } }))
    assert.equal(r.frames.length, 0)
    assert.deepEqual(Object.keys(r.regionCrops[0]), ['id', 'region', 'tickItem', 'reason', 'mime', 'bytes'])
})

test('fullFrames policy sends frames alongside crops', async () => {
    const r = await buildRequest(base({ imagePolicy: { crops: true, frames: true } }))
    assert.equal(r.frames.length, 1)
    assert.equal(r.regionCrops.length, 1)
})

test('text-only sends no images', async () => {
    const r = await buildRequest(base({ decisionMode: 'text-only', imagePolicy: { crops: true, frames: true } }))
    assert.equal(r.frames.length, 0)
    assert.equal(r.regionCrops, undefined)
})

test('crops dropped when policy disallows them', async () => {
    const r = await buildRequest(base({ imagePolicy: { crops: false, frames: true } }))
    assert.equal(r.regionCrops, undefined)
    assert.equal(r.frames.length, 1)
})

test('prompt labels each crop and sends it as an image part', async () => {
    const r = await buildRequest(base({ imagePolicy: { crops: true, frames: false } }))
    const content = buildMessages(r)[1].content
    assert.match(content[1].text, /Region "door".*Tick_Item "Open door".*reason both/)
    assert.equal(content[2].type, 'image_url')
})
