import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEchoGuard } from '../src/audio/echo.js'

const cfg = {
    latencySec: 1, extraSec: 1, clipDefaultSec: 5,
    trackMatch: { threshold: 0.9, lowerThreshold: 0.6, minWords: 2 },
    echo: { recentClueSec: 30, reactionWindowSec: 10 },
}
const tracks = [{ path: 'a.mp3', title: 'A', durationSec: 10, lyrics: 'the quick brown fox jumps over the lazy dog' }]
const make = (extra = {}) => createEchoGuard({ cfg, matcher: {}, library: {}, overlay: {}, tracks, clock: {}, ...extra })

test('referenceText prefers lyrics, then overlay text, then library label', () => {
    const g = make({
        overlay: { audioVersions: { 'Overlay text': 'b.mp3', 'Other': 'a.mp3' } },
        library: { audioclues: { Cat: [{ 'b.mp3': 'Label B' }, { 'c.mp3': 'Label C' }] } },
    })
    assert.match(g.referenceText('a.mp3'), /quick brown fox/)
    assert.equal(g.referenceText('b.mp3'), 'Overlay text')
    assert.equal(g.referenceText('c.mp3'), 'Label C')
    assert.equal(g.referenceText('d.mp3'), null)
})

test('check: echo, low and ok by similarity, only inside the reaction range', () => {
    const g = make()
    g.onAudioClue('a.mp3', 1000, 'agm') // window end 13000, reaction until 23000
    assert.deepEqual(g.check({ startMs: 2000, text: 'The quick brown fox!' }, 3000),
        { result: 'echo', path: 'a.mp3', reason: 'repeats_audio_clue' })
    assert.equal(g.check({ startMs: 2000, text: 'can we have a hint please' }, 3000).result, 'ok')
    assert.equal(g.check({ startMs: 500, text: 'the quick brown fox' }, 3000).result, 'ok')
    assert.equal(g.check({ startMs: 23001, text: 'the quick brown fox' }, 24000).result, 'ok')
    assert.equal(g.check({ startMs: 22000, text: 'the quick brown fox' }, 24000).result, 'echo')
})

test('check: partial similarity is low (echo_uncertain)', () => {
    const g = make()
    g.onAudioClue('a.mp3', 0, 'human')
    const r = g.check({ startMs: 1000, text: 'the quack brawn fax' }, 2000)
    assert.equal(r.result, 'low')
    assert.equal(r.reason, 'echo_uncertain')
})

test('check: no reference text is low (no_comparison_text)', () => {
    const g = make()
    g.onAudioClue('zzz.mp3', 0, 'human')
    assert.deepEqual(g.check({ startMs: 1000, text: 'whoa what was that' }, 2000),
        { result: 'low', path: 'zzz.mp3', reason: 'no_comparison_text' })
})

test('hasRecent expires after recentClueSec', () => {
    const g = make()
    g.onAudioClue('a.mp3', 0, 'agm')
    assert.equal(g.hasRecent(30000), true)
    assert.equal(g.hasRecent(30001), false)
})
