import { registerProvider } from '../registry.js'

/**
 * Test double. Emits `options.segments` (if any) on start and exposes `emit`
 * so tests can push further segments.
 */
export function createFakeTranscriber(options = {}) {
    let handler = null
    return {
        started: false,
        async start(instanceCfg, onSegment) {
            handler = onSegment
            this.started = true
            for (const segment of options.segments ?? []) onSegment(segment)
        },
        emit(segment) {
            if (handler) handler(segment)
        },
        async stop() {
            handler = null
            this.started = false
        },
    }
}

registerProvider('transcriber', 'fake', {
    locality: 'local',
    create: (options) => createFakeTranscriber(options),
})
