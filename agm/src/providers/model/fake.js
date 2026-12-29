import { registerProvider } from '../registry.js'

/**
 * Test double with local locality. Records every request in `calls` and
 * returns `options.assessment` (or the next of `options.assessments`).
 */
export function createFakeModel(options = {}) {
    const calls = []
    const queue = [...(options.assessments ?? [])]
    return {
        calls,
        async assess(request, { signal } = {}) {
            if (signal?.aborted) throw new Error('aborted')
            calls.push(request)
            if (options.error) throw new Error(options.error)
            const next = queue.length > 0 ? queue.shift() : options.assessment
            return {
                completed: [],
                askedForHelp: false,
                rationale: 'fake',
                ...next,
            }
        },
    }
}

registerProvider('model', 'fake', {
    locality: 'local',
    create: (options) => createFakeModel(options),
})
