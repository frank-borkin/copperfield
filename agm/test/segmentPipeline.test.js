import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSegmentPipeline } from '../src/audio/segmentPipeline.js'
import { createPlaybackWindows } from '../src/audio/playbackWindows.js'
import { createTrackMatcher } from '../src/audio/trackMatcher.js'
import { createEchoGuard } from '../src/audio/echo.js'
import { createDecisionWindows } from '../src/ingest/decisionWindows.js'
import { createRedactor, createTranscriptBuffer } from '../src/redactor.js'

const SID = '11111111-1111-4111-8111-111111111111'
const audioCfg = {
    enabled: true, minOverlapFraction: 0.5, playbackChannels: [], introMedia: 'intro.mp4',
    clipDefaultSec: 5, introDefaultSec: 10, latencySec: 0, extraSec: 0,
    echo: { recentClueSec: 60, reactionWindowSec: 10 },
    trackMatch: { threshold: 0.9, lowerThreshold: 0.7, minWords: 3, adjacencyGapSec: 5 },
}
const tracks = [{ path: 'song.mp3', title: 'Song', lyrics: 'the quick brown fox jumps over the lazy dog again and again tonight' }]
const T0 = Date.parse('2025-01-01T12:00:00.000Z')
const iso = (ms) => new Date(T0 + ms).toISOString()

function setup(extra = {}) {
    const rows = []
    const redactor = createRedactor({ names: ['Alice'] })
    const buffer = createTranscriptBuffer({ redactor, log: { write: (e) => rows.push(e) } })
    const windows = createPlaybackWindows({ cfg: audioCfg, tracks })
    const matcher = createTrackMatcher({ tracks, trackMatch: audioCfg.trackMatch })
    const echo = createEchoGuard({ cfg: audioCfg, matcher, tracks, library: { audioclues: { A: [{ 'clue.mp3': 'please open the red box now' }] } } })
    const pipe = createSegmentPipeline({
        audioCfg, windows, matcher, echo, buffer, redactor, instance: 1, sessionId: () => SID,
        decisionLog: { write: (e) => rows.push(e) }, now: () => T0 + 100000, ...extra,
    })
    return { pipe, buffer, rows, windows, echo }
}

test('parser output (ISO strings) is converted to host ms and carries sessionId', () => {
    const { pipe, buffer } = setup()
    const r = pipe.submit({ start: iso(1000), end: iso(2000), text: 'we should try the door' })
    assert.equal(r.class, 'player')
    const [s] = buffer.playerSpeech(T0, T0 + 5000)
    assert.equal(s.startMs, T0 + 1000)
    assert.equal(s.sessionId, SID)
    assert.equal(buffer.purgeSession(SID), 1)
})

test('excluded segment: redacted row with times, title, window; stays out of playerSpeech', () => {
    const { pipe, buffer, rows, windows } = setup()
    windows.onAudioClue('x.mp3', T0, 'agm')
    pipe.submit({ startMs: T0 + 1000, endMs: T0 + 2000, text: 'Alice said hello', segmentId: 'a' })
    const row = rows.find((r) => r.kind === 'segment_excluded')
    assert.equal(row.reasonCategory, 'playback_window')
    assert.equal(row.transcript, '[NAME] said hello')
    assert.equal(row.segStart, T0 + 1000)
    assert.ok(row.windowRef)
    assert.equal(buffer.playerSpeech(T0, T0 + 9000).length, 0)
    assert.equal(buffer.all().length, 1)
    assert.equal(buffer.all()[0].class, 'excluded')
})

test('track match outside any window writes playback_untimed', () => {
    const { pipe, rows } = setup()
    pipe.submit({ startMs: T0, endMs: T0 + 2000, text: 'the quick brown fox jumps' })
    assert.ok(rows.some((r) => r.kind === 'segment_excluded' && r.trackTitle === 'Song'))
    assert.equal(rows.filter((r) => r.kind === 'playback_untimed').length, 1)
})

test('echo of a recent audio clue is suppressed with the audio path', () => {
    const { pipe, buffer, rows, windows, echo } = setup()
    windows.onAudioClue('clue.mp3', T0 - 60000, 'agm') // window long over, so only the echo guard applies
    echo.onAudioClue('clue.mp3', T0 - 3000, 'agm')
    pipe.submit({ startMs: T0, endMs: T0 + 2000, text: 'please open the red box now' })
    const row = rows.find((r) => r.kind === 'echo_suppressed')
    assert.equal(row.audioPath, 'clue.mp3')
    assert.equal(row.reasonCategory, 'repeats_audio_clue')
    assert.equal(buffer.all()[0].class, 'echo')
    assert.equal(buffer.playerSpeech(T0, T0 + 5000).length, 0)
})

test('lyric continuation reclassifies an earlier player segment', () => {
    const { pipe, buffer, rows } = setup()
    pipe.submit({ startMs: T0, endMs: T0 + 2000, text: 'over the lazy dog again', segmentId: 'early' })
    // 'early' alone is at or above threshold? keep it only if it stayed player
    const before = buffer.all()[0].class
    pipe.submit({ startMs: T0 + 3000, endMs: T0 + 5000, text: 'the quick brown fox jumps', segmentId: 'match' })
    const early = buffer.all().find((s) => s.segmentId === 'early')
    assert.equal(early.class, 'excluded')
    if (before === 'player') assert.ok(rows.filter((r) => r.kind === 'segment_excluded').length >= 2)
})

test('late segment writes transcript_late and is neither classified nor buffered', () => {
    const dw = createDecisionWindows({ settleSec: 2 })
    const { pipe, buffer, rows } = setup({ decisionWindows: dw })
    pipe.submit({ startMs: T0 + 10000, endMs: T0 + 11000, text: 'second thing we say' })
    pipe.submit({ startMs: T0 + 8000, endMs: T0 + 9000, text: 'first thing we say' })
    const out = pipe.flush(T0 + 20000)
    assert.equal(out.length, 2)
    assert.deepEqual(buffer.all().map((s) => s.startMs), [T0 + 8000, T0 + 10000])
    const r = pipe.submit({ startMs: T0 + 1000, endMs: T0 + 2000, text: 'too late to matter' })
    assert.equal(r.late, true)
    assert.equal(rows.find((x) => x.kind === 'transcript_late').reasonCategory, 'window_closed')
    assert.equal(buffer.all().length, 2)
})

test('redactor failure drops the segment and writes no text', () => {
    const rows = []
    const redactor = { redact() { throw new Error('boom Alice') } }
    const buffer = createTranscriptBuffer({ redactor, log: { write: (e) => rows.push(e) } })
    const pipe = createSegmentPipeline({
        audioCfg, windows: createPlaybackWindows({ cfg: audioCfg, tracks }),
        matcher: createTrackMatcher({ tracks, trackMatch: audioCfg.trackMatch }),
        buffer, redactor, sessionId: () => SID, decisionLog: { write: (e) => rows.push(e) }, now: () => T0,
    })
    pipe.submit({ startMs: T0, endMs: T0 + 1000, text: 'secret words here', is_playback: true })
    assert.equal(buffer.all().length, 0)
    assert.ok(rows.some((r) => r.kind === 'redaction_failure'))
    assert.ok(rows.filter((r) => r.kind === 'segment_excluded').every((r) => r.transcript === undefined))
})
