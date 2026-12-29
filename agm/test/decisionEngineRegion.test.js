import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { createDecisionLog } from '../src/decisionLog.js'
import { createSessionManager } from '../src/sessions.js'
import { createProgress } from '../src/progress.js'
import { createInstanceView } from '../src/stateMirror.js'
import { createRedactor } from '../src/redactor.js'
import { evaluate, createEngineState } from '../src/decisionEngine.js'
import { createRegionAnalyser } from '../src/region/analyser.js'

const library = { name: 'Test Game', tickItems: { Lock: {}, Safe: {} }, clues: { General: ['Look around'] } }
const calibration = {
    version: 'v0003',
    capturedAt: '1970-01-01T00:00:00Z',
    regions: [{ id: 'r1', name: 'Lock region', tickItem: 'Lock', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }],
}
const regionCfg = {
    enabled: true,
    fullFrames: false,
    whenUnavailable: 'full-frames',
    confirmationCount: 3,
    staleCalibrationDays: 30,
    requireModelConfirmation: false,
}
const confirmed = { suspended: false, perRegion: { r1: { changed: true, occluded: false, prolongedOcclusion: false, confirmed: true } } }
const changed = { suspended: false, perRegion: { r1: { changed: true, occluded: false, prolongedOcclusion: false, confirmed: false } } }
const quiet = { suspended: false, perRegion: { r1: { changed: false, occluded: false, prolongedOcclusion: false, confirmed: false } } }

function setup({ results, regionOverrides = {}, drifting = false, assess } = {}) {
    const db = new Database(':memory:')
    let t = 1_000_000
    const clock = () => t
    const log = createDecisionLog({ db, logRetentionDays: 30, transcriptRetentionDays: 7, mode: 'cloud', decisionMode: 'vision', clock })
    const sessions = createSessionManager({ db, clock })
    const sent = []
    const queue = [...results]
    let n = 0
    const calls = []
    const ctx = {
        instance: 0,
        cfg: { enabled: true, puzzles: { Lock: { stages: [] } } },
        config: {
            mode: 'cloud',
            decisionMode: 'vision',
            minClueGapSec: 60,
            defaultStallSec: 100000,
            selection: { maxFrames: 2, maxTranscriptSec: 60, everyNthFrame: 1 },
            redaction: { enabled: true },
        },
        view: { ...createInstanceView(), state: 'running' },
        progress: createProgress(),
        library,
        synced: true,
        engineState: createEngineState(),
        runningSinceMs: t,
        frames: [],
        region: { cfg: { ...regionCfg, ...regionOverrides }, calibration, requiredItems: [] },
    }
    const deps = {
        sender: {
            sendClue: (i, text) => sent.push(['clue', i, text]),
            sendAudioClue: () => {},
            sendTick: (i, item) => sent.push(['tick', i, item]),
        },
        log,
        cloud: {
            assess: async (req) => {
                calls.push(req)
                return assess ? assess(req) : { completed: [], askedForHelp: false, rationale: 'none' }
            },
        },
        clock,
        sessions,
        redactor: createRedactor({}),
        onError: () => {},
        region: {
            analyser: { analyse: async () => queue.shift() ?? quiet },
            cropBuilder: {
                buildCrops: async (bytes, forward) =>
                    forward.map((f, i) => ({ id: `crop-${n}-${i}`, region: f.region, tickItem: 'Lock', reason: f.reason, mime: 'image/jpeg', bytes: Buffer.from('c') })),
            },
            driftMonitor: { isDrifting: () => drifting, check: () => ({ drifting }) },
        },
    }
    const step = async () => {
        n += 1
        t += 5000
        ctx.frames = [{ id: `f${n}`, bytes: Buffer.from('x'), capturedAtMs: t }]
        return evaluate(ctx, deps)
    }
    const rows = () => db.prepare('SELECT * FROM decisions ORDER BY id').all()
    return { ctx, deps, sent, calls, step, rows }
}

test('a confirmed vision tick-off emits tickitem with Region name and Calibration version, without the model', async () => {
    const s = setup({ results: [confirmed] })
    await s.step()
    assert.deepEqual(s.sent, [['tick', 0, 'Lock']])
    const action = s.rows().find((r) => r.kind === 'action')
    assert.equal(action.region, 'Lock region')
    assert.equal(action.region_version, 3)
    assert.match(action.rationale, /vision tick-off: Lock region, 3 samples/)
    assert.ok(s.rows().some((r) => r.kind === 'region_forward' && r.reason_category === 'region_change'))
    assert.ok(s.rows().some((r) => r.kind === 'region_tick' && r.outcome === 'confirmed'))
    assert.ok(s.ctx.progress.ticked.has('Lock'))
})

test('requests carry crops and no full Frame, and the model is skipped when nothing changed and nobody spoke', async () => {
    const s = setup({ results: [changed, quiet] })
    await s.step()
    assert.equal(s.calls.length, 1)
    assert.equal(s.calls[0].frames.length, 0)
    assert.equal(s.calls[0].regionCrops.length, 1)
    assert.equal(s.calls[0].regionCrops[0].region, 'r1')
    const out = await s.step()
    assert.equal(s.calls.length, 1)
    assert.equal(out.outcome, 'no_region_change_or_speech')
})

test('a reversed item is never re-ticked and the drop is logged once per item and session', async () => {
    const s = setup({ results: [confirmed, confirmed] })
    s.ctx.progress.reversed.add('Lock')
    await s.step()
    await s.step()
    assert.deepEqual(s.sent, [])
    const drops = s.rows().filter((r) => r.kind === 'region_tick')
    assert.equal(drops.length, 1)
    assert.equal(drops[0].outcome, 'suppressed_reversed')
})

test('an already ticked item is dropped as suppressed_ticked', async () => {
    const s = setup({ results: [confirmed] })
    s.ctx.progress.ticked.add('Lock')
    await s.step()
    assert.deepEqual(s.sent, [])
    assert.equal(s.rows().find((r) => r.kind === 'region_tick').outcome, 'suppressed_ticked')
})

test('while paused the analysis and logging continue but nothing is emitted', async () => {
    const s = setup({ results: [confirmed] })
    s.ctx.view.paused = true
    await s.step()
    assert.deepEqual(s.sent, [])
    assert.equal(s.calls.length, 0)
    const rows = s.rows()
    assert.ok(rows.some((r) => r.kind === 'region_forward'))
    assert.equal(rows.find((r) => r.kind === 'region_tick').outcome, 'suppressed_gate')
})

test('requireModelConfirmation needs the model to list the item as well', async () => {
    const s = setup({ results: [confirmed, confirmed], regionOverrides: { requireModelConfirmation: true } })
    await s.step()
    assert.deepEqual(s.sent, [])
    const t = setup({
        results: [confirmed],
        regionOverrides: { requireModelConfirmation: true },
        assess: () => ({ completed: ['Lock'], askedForHelp: false, rationale: 'seen' }),
    })
    await t.step()
    assert.deepEqual(t.sent, [['tick', 0, 'Lock']])
    assert.equal(t.rows().find((r) => r.kind === 'action').region, 'Lock region')
})

test('with Camera_Drift no crops go out and no vision tick-off is acted on, while model ticks still work', async () => {
    const s = setup({
        results: [{ suspended: true, perRegion: {} }],
        drifting: true,
        assess: () => ({ completed: ['Safe'], askedForHelp: false, rationale: 'seen' }),
    })
    s.ctx.region.cfg.fullFrames = true
    await s.step()
    assert.equal(s.calls.length, 1)
    assert.deepEqual(s.calls[0].regionCrops ?? [], [])
    assert.deepEqual(s.sent, [['tick', 0, 'Safe']])
    assert.ok(!s.rows().some((r) => r.kind === 'region_forward' || r.kind === 'region_tick'))
})

test('a vision tick-off still goes out when the model call fails', async () => {
    const s = setup({
        results: [confirmed],
        assess: () => {
            throw new Error('down')
        },
    })
    s.ctx.cfg.puzzles = {}
    await s.step()
    assert.deepEqual(s.sent, [['tick', 0, 'Lock']])
    assert.ok(s.rows().some((r) => r.kind === 'cloud_failure'))
})

test('prolonged occlusion writes a region_occlusion row and no_calibration writes one region_state row per session', async () => {
    const s = setup({
        results: [{ suspended: false, perRegion: { r1: { changed: false, occluded: true, prolongedOcclusion: true, confirmed: false } } }],
    })
    await s.step()
    assert.ok(s.rows().some((r) => r.kind === 'region_occlusion' && r.reason_category === 'prolonged' && r.region === 'Lock region'))

    const u = setup({ results: [] })
    u.ctx.region.calibration = null
    await u.step()
    await u.step()
    assert.equal(u.rows().filter((r) => r.kind === 'region_state' && r.reason_category === 'no_calibration').length, 1)
    // Fallback is full Frames, so the request still carries the Frame.
    assert.equal(u.calls[0].frames.length, 1)
})

test('Text_Only_Mode runs no analyser and sends no images', async () => {
    const s = setup({ results: [confirmed] })
    s.ctx.config.decisionMode = 'text-only'
    let ran = false
    s.deps.region.analyser.analyse = async () => {
        ran = true
        return confirmed
    }
    await s.step()
    assert.equal(ran, false)
    assert.deepEqual(s.sent, [])
})

// The real analyser, driven by a fake imaging layer: canvases are 4x4 luma grids.
test('the analyser confirms after the Confirmation_Count of steady changed samples and then re-baselines', async () => {
    const canvasOf = (v) => ({ w: 4, h: 4, luma: new Uint8Array(16).fill(10), rgb: new Uint8Array(48).fill(v), mask: new Uint8Array(16).fill(1) })
    let value = 10
    const imaging = {
        decodeFrame: async () => ({ w: 40, h: 40, fullW: 40, fullH: 40, rgb: new Uint8Array(40 * 40 * 3).fill(value) }),
        regionCanvas: async () => {
            const c = canvasOf(value)
            // Make a block of pixels differ so the mean-removed comparison sees a change.
            if (value === 200) for (let i = 0; i < 8; i++) c.luma[i] = 255
            return c
        },
    }
    const analyser = createRegionAnalyser({ imaging })
    const cfg = { changeThreshold: 0.15, pixelDelta: 28, confirmationCount: 3, frameIntervalSec: 5, occlusion: { personOverlapFraction: 0.5, skinChangeFraction: 0.99, maxOccludedSec: 60 } }
    const region = { id: 'r1', rect: { x: 0, y: 0, w: 1, h: 1 } }
    const run = (i) => analyser.analyse({ instance: 0, frame: { id: `f${i}`, bytes: Buffer.from('x') }, regions: [region], cfg, nowMs: i * 5000 })
    assert.equal((await run(1)).perRegion.r1.confirmed, false) // baseline
    value = 200
    assert.equal((await run(2)).perRegion.r1.confirmed, false)
    assert.equal((await run(3)).perRegion.r1.confirmed, false)
    assert.equal((await run(4)).perRegion.r1.confirmed, false) // steady counting starts at the second changed sample
    assert.equal((await run(5)).perRegion.r1.confirmed, true)
    assert.equal((await run(6)).perRegion.r1.changed, false) // re-baselined
})
