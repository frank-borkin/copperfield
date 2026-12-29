import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifySegment, reclassifyContinuations } from '../src/audio/classifier.js'
import { createPlaybackWindows } from '../src/audio/playbackWindows.js'
import { createTrackMatcher } from '../src/audio/trackMatcher.js'

const audioCfg = {
    enabled: true, minOverlapFraction: 0.5, playbackChannels: ['spk'],
    introMedia: 'intro.mp4', clipDefaultSec: 5, introDefaultSec: 10, latencySec: 0, extraSec: 0,
}
const tracks = [{ path: 'song.mp3', title: 'Song', lyrics: 'the quick brown fox jumps over the lazy dog again and again tonight' }]
const trackMatch = { threshold: 0.9, lowerThreshold: 0.7, minWords: 3, adjacencyGapSec: 5 }
const mk = (extra = {}) => {
    const windows = createPlaybackWindows({ cfg: audioCfg, tracks })
    const matcher = createTrackMatcher({ tracks, trackMatch })
    return { audioCfg, windows, matcher, clock: { certain: true }, now: 0, ...extra }
}
const seg = (o = {}) => ({ startMs: 100000, endMs: 102000, text: 'hello there everyone', ...o })

test('disabled returns player without consulting sources', () => {
    const r = classifySegment(seg({ is_playback: true }), { audioCfg: { enabled: false } })
    assert.deepEqual(r, { class: 'player', reason: null })
})
test('plain segment is player', () => {
    assert.equal(classifySegment(seg(), mk()).class, 'player')
})
test('device tag and channel exclude', () => {
    assert.equal(classifySegment(seg({ is_playback: true }), mk()).category, 'device_tag')
    assert.equal(classifySegment(seg({ channel: 'spk' }), mk()).class, 'excluded')
})
test('game plus player verdicts conflict', () => {
    const ctx = mk()
    ctx.windows.onAudioClue('x.mp3', 100000, 'agm')
    const r = classifySegment(seg({ is_playback: false }), ctx)
    assert.equal(r.class, 'low_confidence')
    assert.equal(r.category, 'tag_conflict')
})
test('window overlap: full excludes, partial is low, none is player', () => {
    const ctx = mk()
    ctx.windows.onAudioClue('x.mp3', 100000, 'agm') // 100000..105000
    assert.equal(classifySegment(seg(), ctx).category, 'playback_window')
    assert.ok(classifySegment(seg(), ctx).windowRef)
    assert.equal(classifySegment(seg({ startMs: 104000, endMs: 110000 }), ctx).category, 'partial_overlap')
    assert.equal(classifySegment(seg({ startMs: 200000, endMs: 201000 }), ctx).class, 'player')
})
test('uncertain clock or future timestamp is low', () => {
    assert.equal(classifySegment(seg(), mk({ clock: { certain: false } })).category, 'clock_uncertain')
    assert.equal(classifySegment(seg(), mk({ clock: { certain: true, futureFlag: true } })).class, 'low_confidence')
})
test('track match excludes with title; untimed flagged', () => {
    const r = classifySegment(seg({ text: 'the quick brown fox jumps' }), mk())
    assert.equal(r.class, 'excluded')
    assert.equal(r.category, 'track_match')
    assert.equal(r.trackTitle, 'Song')
    assert.equal(r.match.untimed, true)
})
test('source exception counts as low undeterminable', () => {
    const ctx = mk({ matcher: { match() { throw new Error('x') }, continues() { return { verdict: 'none' } } } })
    const r = classifySegment(seg(), ctx)
    assert.equal(r.class, 'low_confidence')
    assert.equal(r.category, 'undeterminable')
})
test('failing source never yields player when another says game', () => {
    const ctx = mk({ matcher: { match() { throw new Error('x') } } })
    assert.equal(classifySegment(seg({ is_playback: true }), ctx).class, 'excluded')
})
test('continuation of the last match is excluded; earlier continuation is reclassified', () => {
    const ctx = mk()
    const first = classifySegment(seg({ text: 'the quick brown fox jumps', startMs: 100000, endMs: 102000 }), ctx)
    const last = { track: first.match.track, position: first.match.position, startMs: 100000, endMs: 102000 }
    const next = classifySegment(seg({ text: 'ovr the lazy dag', startMs: 103000, endMs: 105000 }), { ...ctx, lastMatch: last })
    assert.equal(next.class, 'excluded')
    assert.equal(next.match.continuation, true)
    const re = reclassifyContinuations(
        { track: tracks[0], position: { start: 5, end: 8 }, startMs: 103000, endMs: 105000 },
        [{ startMs: 100000, endMs: 102000, text: 'the quick brown fox jumps' }, { startMs: 100000, endMs: 102000, text: 'zzz qqq www' }],
        ctx,
    )
    assert.equal(re.length, 1)
    assert.equal(re[0].classification.class, 'excluded')
})
