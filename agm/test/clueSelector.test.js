import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { selectClue, validateOverlay } from '../src/clueSelector.js'
import { createProgress } from '../src/progress.js'

const library = {
    tickItems: { A: false, B: false },
    clues: {
        General: ['g1', 'g2'],
        Cat: ['one\ntwo', 'three'],
    },
    audioclues: { Cat: [{ 'media/x/1.mp3': 'label' }] },
}
const puzzleCfg = {
    stages: [
        { category: 'Cat', text: 'one\ntwo' },
        { category: 'Cat', text: 'three' },
    ],
}

test('returns stages in order, replacing newlines with <br>', () => {
    const progress = createProgress()
    let c = selectClue({ library, puzzleCfg, audioVersions: {}, progress, puzzle: 'A' })
    assert.deepEqual(c, { kind: 'clue', text: 'one<br>two', puzzle: 'A', stage: 0, category: 'Cat' })
    progress.sentTexts.add('one<br>two') // human clue, wire form
    c = selectClue({ library, puzzleCfg, audioVersions: {}, progress, puzzle: 'A' })
    assert.equal(c.stage, 1)
})

test('falls back to General, then null', () => {
    const progress = createProgress()
    for (const t of ['one\ntwo', 'three', 'g1']) progress.sentTexts.add(t)
    const c = selectClue({ library, puzzleCfg, audioVersions: {}, progress, puzzle: 'A' })
    assert.equal(c.category, 'General')
    assert.equal(c.text, 'g2')
    progress.sentTexts.add('g2')
    assert.equal(selectClue({ library, puzzleCfg, audioVersions: {}, progress, puzzle: 'A' }), null)
})

test('prefers audio version unless already sent', () => {
    const progress = createProgress()
    const audioVersions = { three: 'media/x/1.mp3' }
    progress.sentTexts.add('one\ntwo')
    let c = selectClue({ library, puzzleCfg, audioVersions, progress, puzzle: 'A', sentAudio: new Set() })
    assert.equal(c.kind, 'audioclue')
    assert.equal(c.audioPath, 'media/x/1.mp3')
    c = selectClue({ library, puzzleCfg, audioVersions, progress, puzzle: 'A', sentAudio: new Set(['media/x/1.mp3']) })
    assert.equal(c.kind, 'clue')
})

test('validateOverlay reports unknown references', () => {
    assert.deepEqual(validateOverlay(library, { puzzles: { A: puzzleCfg }, audioVersions: { three: 'media/x/1.mp3' } }), [])
    const errors = validateOverlay(library, {
        puzzles: { A: { stages: [{ category: 'Cat', text: 'nope' }, { category: 'Nope', text: 'x' }] } },
        audioVersions: { three: 'bad.mp3' },
    })
    assert.equal(errors.length, 3)
})

test('pilot.example.json validates against the real games.json', () => {
    const games = JSON.parse(readFileSync(new URL('../../config/games.json', import.meta.url), 'utf8'))
    const pilot = JSON.parse(readFileSync(new URL('../config/pilot.example.json', import.meta.url), 'utf8'))
    const inst = pilot.instances[0]
    const game = games.find((g) => g.name === inst.gameKey)
    assert.deepEqual(validateOverlay(game, inst), [])
})
