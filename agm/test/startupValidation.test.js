import { test } from 'node:test'
import assert from 'node:assert/strict'
// The fake pose estimator is registered only under NODE_ENV=test, so set it before the import.
process.env.NODE_ENV = 'test'
const { validateStartup, regionClass } = await import('../src/startupValidation.js')
const { isLocalAddress, hostAllowed } = await import('../src/localHostGuard.js')

const registry = {
    transcriber: new Map([['whisper-local', { locality: 'local' }], ['remote-asr', { locality: 'remote' }]]),
    model: new Map([['local-x', { locality: 'local' }], ['cloud-x', { locality: 'remote' }]]),
}

const base = () => ({
    mode: 'cloud',
    decisionMode: 'vision',
    logRetentionDays: 30,
    transcriptRetentionDays: 7,
    redaction: { enabled: true, names: ['Alice'] },
    governance: { dpiaRef: 'D1', dpiaDate: '2025-01-15', liaRef: 'L1', liaDate: '2025-01-15' },
    privacy: {
        providerName: 'p',
        region: 'GB',
        providerRetentionDays: 0,
        maxProviderRetentionDays: 0,
        processorStatus: 'processor',
        dpaRef: 'DPA',
        noTraining: true,
    },
    transcriber: { kind: 'whisper-local' },
    games: {
        g: {
            latencySec: 1, extraSec: 3, clipDefaultSec: 20, introDefaultSec: 90,
            minOverlapFraction: 0.6, playbackChannels: ['playback'],
            trackMatch: { threshold: 0.8, lowerThreshold: 0.6, minWords: 4, adjacencyGapSec: 4 },
            echo: { recentClueSec: 60, reactionWindowSec: 20 }, tracks: [],
        },
    },
    instances: [{ instanceId: 0, enabled: true, gameKey: 'g' }],
})

const run = (c, opts) => validateStartup(c, registry, '2025-06-01', opts)
const fields = (r) => r.fatal.map((i) => i.field)

test('valid cloud config has no issues', () => {
    const r = run(base())
    assert.deepEqual(r.fatal, [])
    assert.equal(r.instanceRefusals.size, 0)
    assert.equal(r.effectiveGovernance.get(0).dpiaRef, 'D1')
})

test('invalid modes and retention are fatal', () => {
    const c = base()
    c.mode = 'x'
    c.decisionMode = 'y'
    c.transcriptRetentionDays = 31
    assert.deepEqual(fields(run(c)), ['mode', 'decisionMode', 'transcriptRetentionDays'])
    const d = base()
    delete d.logRetentionDays
    d.transcriptRetentionDays = -1
    assert.deepEqual(fields(run(d)), ['logRetentionDays', 'transcriptRetentionDays'])
})

test('redaction pattern and placeholder name checks', () => {
    const c = base()
    c.redaction = { enabled: true, names: ['[Email]'], extraPatterns: [{ type: 'ID', pattern: '(', flags: '' }] }
    assert.deepEqual(fields(run(c)), ['redaction.extraPatterns[0].pattern', 'redaction.names[0]'])
    c.redaction.enabled = false
    assert.deepEqual(run(c).fatal, [])
})

test('governance gate disables only the failing instance, instance overrides global', () => {
    const c = base()
    c.instances = [
        { instanceId: 0, enabled: true, gameKey: 'g', governance: { dpiaRef: '  ' } },
        { instanceId: 1, enabled: true, gameKey: 'g', governance: { liaDate: '2099-01-01' } },
        { instanceId: 2, enabled: true, gameKey: 'g', governance: { liaRef: 'OWN', liaDate: '2025-06-01' } },
        { instanceId: 3, enabled: true, gameKey: 'g', governance: { dpiaDate: '2025-02-30' } },
    ]
    const r = run(c)
    assert.deepEqual(r.fatal, [])
    assert.deepEqual([...r.instanceRefusals.keys()], [0, 1, 3])
    assert.match(r.instanceRefusals.get(0)[0].message, /dpiaRef/)
    assert.equal(r.effectiveGovernance.get(2).liaRef, 'OWN')
})

test('privacy declaration gate', () => {
    const c = base()
    c.privacy.noTraining = false
    c.privacy.dpaRef = ' '
    c.privacy.processorStatus = 'controller'
    c.privacy.providerRetentionDays = 5
    assert.deepEqual(fields(run(c)).sort(), [
        'privacy.dpaRef',
        'privacy.noTraining',
        'privacy.processorStatus',
        'privacy.providerRetentionDays',
    ])
    assert.deepEqual(fields(run({ ...base(), privacy: undefined })), ['privacy'])
})

test('transfer mechanism needed only for restricted regions', () => {
    const c = base()
    c.privacy.region = 'US'
    assert.deepEqual(fields(run(c)), ['privacy.transferMechanism'])
    c.privacy.transferMechanism = 'UK-US data bridge'
    assert.deepEqual(run(c).fatal, [])
    c.privacy.region = 'fr'
    c.privacy.transferMechanism = ''
    assert.deepEqual(run(c).fatal, [])
    assert.equal(regionClass('gb'), 'uk')
    assert.equal(regionClass('XX'), 'restricted')
    assert.equal(regionClass(undefined), 'restricted')
})

test('local mode ignores privacy and checks endpoint, allowlist and locality', () => {
    const c = base()
    c.mode = 'local'
    delete c.privacy
    c.localModel = { kind: 'local-x', endpoint: 'http://127.0.0.1:11434/v1', model: 'm' }
    c.localHostAllowlist = ['127.0.0.1']
    assert.deepEqual(run(c).fatal, [])

    c.localHostAllowlist = ['10.0.0.5']
    assert.deepEqual(fields(run(c)), ['localModel.endpoint'])
    c.localHostAllowlist = ['127.0.0.1', '8.8.8.8']
    assert.deepEqual(fields(run(c)), ['localHostAllowlist[1]'])
    c.localHostAllowlist = ['127.0.0.1']
    c.localModel.kind = 'cloud-x'
    assert.deepEqual(fields(run(c)), ['localModel.kind'])
    c.localModel = { kind: 'local-x' }
    assert.deepEqual(fields(run(c)), ['localModel.endpoint', 'localModel.model'])
})

test('hostname allowlist entries use resolved addresses when supplied', () => {
    const c = base()
    c.mode = 'local'
    c.localModel = { kind: 'local-x', endpoint: 'http://llm.lan:1/v1', model: 'm' }
    c.localHostAllowlist = ['LLM.lan.']
    assert.deepEqual(run(c).fatal, [])
    assert.deepEqual(run(c, { resolved: new Map([['llm.lan', ['192.168.1.5']]]) }).fatal, [])
    assert.deepEqual(fields(run(c, { resolved: { 'llm.lan': ['192.168.1.5', '1.1.1.1'] } })), ['localHostAllowlist[0]'])
})

test('remote transcriber kind is fatal', () => {
    const c = base()
    c.transcriber = { kind: 'remote-asr' }
    assert.deepEqual(fields(run(c)), ['transcriber.kind'])
})

test('isLocalAddress', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '::1', 'fc00::1', 'fd12::1', '::ffff:192.168.1.1', '::ffff:7f00:1'])
        assert.equal(isLocalAddress(ip), true, ip)
    for (const ip of ['172.32.0.1', '8.8.8.8', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', 'fe80::1', '::', '::ffff:8.8.8.8', '::ffff:169.254.1.1', '2001:db8::1', 'nope', '', '256.1.1.1', '1.2.3'])
        assert.equal(isLocalAddress(ip), false, ip)
})

test('hostAllowed normalises and matches exactly', () => {
    assert.equal(hostAllowed('Localhost.', ['localhost']), true)
    assert.equal(hostAllowed('[::1]', ['0:0:0:0:0:0:0:1']), true)
    assert.equal(hostAllowed('a.localhost', ['localhost']), false)
    assert.equal(hostAllowed('x', ['*']), false)
})

// Gesture, Region_Vision and Calibration_Tool (Task 19.2)
const gestureBase = () => ({
    ...base(),
    minClueGapSec: 60,
    gesture: {
        enabled: true, frameRate: 3, windowSec: 4, keypointConfidence: 0.3, headProximity: 1.5,
        cooldownSec: 10, minGapSec: 20, deferralExpirySec: 30, poseEstimator: { kind: 'fake' },
    },
    instances: [{ instanceId: 0, enabled: true, gameKey: 'g', rtspUrl: 'rtsp://x' }],
})
const regionBase = () => ({
    ...base(),
    regionVision: {
        enabled: true, calibration: 'room1', staleCalibrationDays: 30,
        occlusion: { personOverlapFraction: 0.3, skinChangeFraction: 0.2, maxOccludedSec: 20 },
        drift: { shiftFraction: 0.05, minCorrelation: 0.8, lumaDelta: 40, sharpnessRatio: 0.5, confirmSamples: 3, clearSamples: 3 },
    },
})

test('valid gesture config is effective with defaults and no refusal', () => {
    const r = run(gestureBase())
    assert.equal(r.gestureRefusals.size, 0)
    const g = r.effectiveGesture.get(0)
    assert.equal(g.enabled, true)
    assert.equal(g.holdSec, 1)
    assert.equal(g.majorityFraction, 0.5)
    assert.deepEqual(r.fatal, [])
})

test('gesture refusals name the field and leave the instance enabled', () => {
    const cases = [
        ['frameRate', (c) => { c.gesture.frameRate = 6 }],
        ['windowSec', (c) => { c.gesture.windowSec = 0.5 }],
        ['minGapSec', (c) => { c.gesture.minGapSec = 60 }],
        ['keypointConfidence', (c) => { c.gesture.keypointConfidence = 1.5 }],
        ['poseEstimator', (c) => { delete c.gesture.poseEstimator }],
        ['poseEstimator.kind', (c) => { c.gesture.poseEstimator.kind = 'nope' }],
        ['rtspUrl', (c) => { delete c.instances[0].rtspUrl }],
    ]
    for (const [name, mutate] of cases) {
        const c = gestureBase()
        mutate(c)
        const r = run(c)
        const f = r.gestureRefusals.get(0)?.map((i) => i.field) ?? []
        assert.ok(f.some((x) => x.endsWith(name)), `${name}: ${f}`)
        assert.equal(r.effectiveGesture.get(0).enabled, false)
        assert.equal(r.instanceRefusals.has(0), false)
        assert.deepEqual(r.fatal, [])
    }
})

test('disabled gesture is not validated', () => {
    const c = gestureBase()
    c.gesture.enabled = false
    c.gesture.frameRate = 99
    assert.equal(run(c).gestureRefusals.size, 0)
})

test('valid region vision is on and reports full_frames_enabled', () => {
    const c = regionBase()
    c.regionVision.fullFrames = true
    const r = run(c)
    assert.equal(r.regionRefusals.size, 0)
    assert.equal(r.effectiveRegionVision.get(0).enabled, true)
    assert.deepEqual(r.regionStateRows, [{ instanceId: 0, reason_category: 'full_frames_enabled' }])
})

test('region refusals turn it off, name the field and keep the instance', () => {
    const cases = [
        ['calibration', (c) => { delete c.regionVision.calibration }],
        ['changeThreshold', (c) => { c.regionVision.changeThreshold = 0 }],
        ['pixelDelta', (c) => { c.regionVision.pixelDelta = 300 }],
        ['occlusion.maxOccludedSec', (c) => { delete c.regionVision.occlusion.maxOccludedSec }],
        ['drift.clearSamples', (c) => { c.regionVision.drift.clearSamples = 1.5 }],
        ['overlapAllowance', (c) => { c.regionVision.overlapAllowance = 1 }],
        ['minRegionSize', (c) => { c.regionVision.minRegionSize = 0 }],
        ['whenUnavailable', (c) => { c.regionVision.whenUnavailable = 'text-only' }],
    ]
    for (const [name, mutate] of cases) {
        const c = regionBase()
        mutate(c)
        const r = run(c)
        const f = r.regionRefusals.get(0)?.map((i) => i.field) ?? []
        assert.ok(f.some((x) => x.endsWith(name)), `${name}: ${f}`)
        assert.equal(r.effectiveRegionVision.get(0).enabled, false)
        assert.equal(r.instanceRefusals.has(0), false)
    }
})

test('region vision in text-only mode is off without an error and plans one text_only row', () => {
    const c = regionBase()
    c.decisionMode = 'text-only'
    delete c.regionVision.calibration
    const r = run(c)
    assert.equal(r.regionRefusals.size, 0)
    assert.equal(r.effectiveRegionVision.get(0).enabled, false)
    assert.deepEqual(r.regionStateRows, [{ instanceId: 0, reason_category: 'text_only' }])
})

test('calibrationTool refusals do not stop the AGM', () => {
    const ok = { ...base(), calibrationTool: { enabled: true, operatorsFile: 'ops.json', allowedHosts: ['localhost:9'] } }
    assert.deepEqual(run(ok).calibrationToolRefusals, [])
    for (const [name, patch] of [
        ['bind', { bind: '8.8.8.8' }],
        ['operatorsFile', { operatorsFile: '  ' }],
        ['allowedHosts', { allowedHosts: [] }],
    ]) {
        const r = run({ ...base(), calibrationTool: { ...ok.calibrationTool, ...patch } })
        assert.deepEqual(r.calibrationToolRefusals.map((i) => i.field), [`calibrationTool.${name}`])
        assert.deepEqual(r.fatal, [])
    }
    assert.deepEqual(run({ ...ok, calibrationTool: { enabled: false } }).calibrationToolRefusals, [])
})
