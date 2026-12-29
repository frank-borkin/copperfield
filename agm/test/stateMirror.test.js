import test from 'node:test'
import assert from 'node:assert/strict'
import { applyStatus } from '../src/stateMirror.js'

const base = { instance: 1, state: 'running', tick_items: {} }

test('audio clues from last_actions carry path and t; AGM ones are exposed as agm_audioclue', () => {
    const status = {
        ...base,
        last_actions: [
            { t: 100, gm: 'Bob', type: 'audioclue', text: 'media/a/1.mp3' },
            { t: 200, gm: 'AI', type: 'audioclue', text: 'media/a/2.mp3' },
            { t: 300, gm: 'AI', type: 'clue', text: 'hi' },
        ],
    }
    const { state, events } = applyStatus(null, status, 1000)
    assert.deepEqual(
        events.map((e) => [e.type, e.path, e.t]),
        [
            ['human_audioclue', 'media/a/1.mp3', 100],
            ['agm_audioclue', 'media/a/2.mp3', 200],
        ]
    )
    assert.equal(applyStatus(state, status, 2000).events.length, 0)
})

test('log fallback yields audio events with path', () => {
    const status = { ...base, log: '01:00 AI sent audioclue: media/a/2.mp3<br>00:30 Bob sent audioclue: media/a/1.mp3<br>' }
    const { events } = applyStatus(null, status, 1000)
    assert.deepEqual(events.map((e) => [e.type, e.path]), [
        ['human_audioclue', 'media/a/1.mp3'],
        ['agm_audioclue', 'media/a/2.mp3'],
    ])
})
