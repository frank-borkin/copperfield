import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import {
    buildTileGrabArgs,
    buildTileEncodeArgs,
    joinTiles,
    createTiledCapture,
} from '../src/tiledCapture.js'

const SIZE = { width: 2, height: 2 }
const TILE_BYTES = 2 * 2 * 3

test('buildTileGrabArgs scales to a fixed tile and keeps the URL as one argument', () => {
    const args = buildTileGrabArgs('rtsp://cam/a b', { width: 1280, height: 720 })
    assert.equal(args[args.indexOf('-i') + 1], 'rtsp://cam/a b')
    assert.ok(args.some((a) => a.startsWith('scale=1280:720') && a.includes('pad=1280:720')))
    assert.ok(args.includes('rawvideo'))
})

test('buildTileEncodeArgs reads raw RGB at the joined size', () => {
    const args = buildTileEncodeArgs({ width: 3840, height: 720 })
    assert.equal(args[args.indexOf('-s') + 1], '3840x720')
    assert.ok(args.includes('mjpeg'))
})

test('joinTiles places tiles left to right, row by row, and blacks out a null tile', () => {
    const a = Buffer.alloc(TILE_BYTES, 1)
    const c = Buffer.alloc(TILE_BYTES, 3)
    const out = joinTiles([a, null, c], SIZE)
    assert.equal(out.length, TILE_BYTES * 3)
    const rowBytes = 2 * 3
    for (let y = 0; y < 2; y++) {
        const row = out.subarray(y * rowBytes * 3, (y + 1) * rowBytes * 3)
        assert.ok(row.subarray(0, rowBytes).every((b) => b === 1))
        assert.ok(row.subarray(rowBytes, rowBytes * 2).every((b) => b === 0))
        assert.ok(row.subarray(rowBytes * 2).every((b) => b === 3))
    }
})

/** Fake ffmpeg: grabs return a tile filled with the camera number, or fail; the encoder echoes its input size. */
function fakeSpawn({ failUrls = [], encoded = [] } = {}) {
    return (_cmd, args) => {
        const child = new EventEmitter()
        child.stdout = new PassThrough()
        child.stdin = new PassThrough()
        child.kill = () => {}
        const url = args[args.indexOf('-i') + 1]
        setImmediate(() => {
            if (url === '-') {
                const chunks = []
                child.stdin.on('data', (c) => chunks.push(c))
                child.stdin.on('end', () => {
                    encoded.push(Buffer.concat(chunks))
                    child.stdout.end(Buffer.from('jpeg'))
                    child.emit('close', 0)
                })
            } else if (failUrls.includes(url)) {
                child.stdout.end()
                child.emit('close', 1)
            } else {
                child.stdout.end(Buffer.alloc(TILE_BYTES, Number(url.slice(-1))))
                child.emit('close', 0)
            }
        })
        return child
    }
}

test('createTiledCapture joins every camera in order and returns the JPEG', async () => {
    const encoded = []
    const capture = createTiledCapture({
        cameras: ['rtsp://c/1', 'rtsp://c/2'],
        tileWidth: 2,
        tileHeight: 2,
        spawnFn: fakeSpawn({ encoded }),
        logger: { warn() {} },
    })
    assert.equal((await capture()).toString(), 'jpeg')
    assert.equal(encoded[0][0], 1)
    assert.equal(encoded[0][6], 2)
})

test('one failed camera leaves a black tile and warns once; all failing rejects', async () => {
    const encoded = []
    const warnings = []
    const failUrls = ['rtsp://c/2']
    const capture = createTiledCapture({
        cameras: ['rtsp://c/1', 'rtsp://c/2'],
        tileWidth: 2,
        tileHeight: 2,
        spawnFn: fakeSpawn({ failUrls, encoded }),
        logger: { warn: (m) => warnings.push(m) },
    })
    await capture()
    await capture()
    assert.equal(encoded[0][6], 0)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /camera 2 of 2/)
    failUrls.push('rtsp://c/1')
    await assert.rejects(capture(), /all cameras failed/)
})
