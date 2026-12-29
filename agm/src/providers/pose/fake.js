import { registerProvider } from '../registry.js'

/**
 * Test double for a PoseEstimator. `options.script` is a list of Person[]
 * results returned by successive `detect` calls (the last entry repeats).
 * `options.persons` is a single Person[] returned every time. Counts calls.
 */
export function createFakePoseEstimator(options = {}) {
    const script = options.script ?? [options.persons ?? []]
    return {
        loadCalls: 0,
        detectCalls: 0,
        closeCalls: 0,
        async load() {
            this.loadCalls++
        },
        async detect(frame, opts = {}) {
            if (opts.signal?.aborted) throw new Error('aborted')
            const result = script[Math.min(this.detectCalls, script.length - 1)]
            this.detectCalls++
            return typeof result === 'function' ? result(frame) : [...result]
        },
        async close() {
            this.closeCalls++
        },
    }
}

registerProvider('pose', 'fake', {
    locality: 'local',
    create: (options) => createFakePoseEstimator(options),
})
