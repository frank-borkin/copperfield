import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPlaybackWindows } from '../src/audio/playbackWindows.js'

const cfg = {
    introMedia: 'intro.mp4', backgroundTrack: 'bg.mp3', backgroundStates: ['running'],
    introDefaultSec: 10, clipDefaultSec: 5, latencySec: 1, extraSec: 1, maxTranscriptAgeSec: 60,
}
const tracks = [{ path: 'clip.mp3', title: 'Clip', durationSec: 20 }]
const make = () => createPlaybackWindows({ cfg, tracks, clock: {} })

test('listed clip uses durationSec, unlisted uses defaults', () => {
    const w = make()
    const a = w.onAudioClue('clip.mp3', 1000, 'agm')
    const b = w.onAudioClue('other.mp3', 1000, 'human')
    const i = w.onIntroStart(0)
    assert.equal(a.endMs, 1000 + 22000)
    assert.equal(b.endMs, 1000 + 7000)
    assert.equal(i.endMs, 12000)
})

test('overlap uses union of intro and clue windows, never background', () => {
    const w = make()
    w.onStateChange('intro', 'running', 0)
    w.onAudioClue('other.mp3', 10000, 'agm') // 10000..17000
    assert.equal(w.overlap(0, 5000).fraction, 0)
    assert.equal(w.overlap(8000, 12000).fraction, 0.5)
    assert.equal(w.overlap(10000, 10000).fraction, 1)
    assert.equal(w.overlap(9000, 9000).fraction, 0)
})

test('background window stays open until state leaves running; windowForTrack finds it', () => {
    const w = make()
    w.onStateChange('intro', 'running', 100)
    assert.equal(w.windowForTrack('bg.mp3', 50000, 51000).kind, 'background')
    assert.equal(w.windows(0, 5000)[0].endMs, 5000)
    w.onStateChange('running', 'reset', 2000)
    assert.equal(w.windowForTrack('bg.mp3', 50000, 51000), null)
})

test('prune removes windows after maxTranscriptAgeSec past their end', () => {
    const w = make()
    w.onAudioClue('other.mp3', 0, 'agm') // ends 7000
    w.prune(60000)
    assert.equal(w.windows(0, 100000).length, 1)
    w.prune(67001)
    assert.equal(w.windows(0, 100000).length, 0)
})
