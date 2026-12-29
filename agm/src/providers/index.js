/**
 * Pluggable providers. Decision logic depends only on the interfaces below.
 *
 * @typedef {Object} TranscriptSegment
 * @property {string} text
 * @property {number} startMs
 * @property {number} endMs
 * @property {string} [segmentId]
 * @property {number} [confidence]
 * @property {string} [speaker]
 * @property {string} [channel]
 * @property {boolean} [isPlayback]
 * @property {string} [source]
 *
 * @typedef {Object} TranscriberProvider
 * @property {(instanceCfg: object, onSegment: (segment: TranscriptSegment) => void) => Promise<void>} start
 * @property {() => Promise<void>} stop
 *
 * @typedef {Object} AssessRequest
 * There is deliberately no audio field, no Track_List field, no gesture or
 * keypoint field, and no session, instance-booking or player identifier.
 * @property {number} instance
 * @property {string} gameName
 * @property {string[]} tickItems
 * @property {{id: string, mime: 'image/jpeg', bytes: Buffer}[]} frames
 * @property {{id: string, region: string, tickItem?: string, reason: 'region_change'|'transcript_evidence'|'both', mime: 'image/jpeg', bytes: Buffer}[]} [regionCrops]
 * @property {{text: string, tMs: number}[]} transcript
 * @property {boolean} recentAudioClue true while a Recent_Audio_Clue exists; carries no path or text
 * @property {string} untrustedDelimiter per-request random token delimiting the one transcript block; never occurs in the transcript text
 * @property {Object<string, boolean>} tickState
 * @property {boolean} visionEnabled
 * @property {string|null} [stuckPuzzle]
 *
 * @typedef {Object} Assessment
 * @property {string[]} completed
 * @property {boolean} askedForHelp
 * @property {string} rationale
 *
 * @typedef {Object} ModelProvider
 * @property {(request: AssessRequest, opts?: {signal?: AbortSignal}) => Promise<Assessment>} assess
 *
 * @typedef {'nose'|'left_eye'|'right_eye'|'left_ear'|'right_ear'|'left_shoulder'|'right_shoulder'|'left_wrist'|'right_wrist'} KeypointName
 *
 * @typedef {Object} Person
 * One detected person in one frame. There is no identifier, and the list a
 * PoseEstimator returns is unordered. Keypoints are in pixels of the input
 * frame and `c` is confidence from 0 to 1.
 * @property {{x: number, y: number, w: number, h: number}} [box]
 * @property {Partial<Record<KeypointName, {x: number, y: number, c: number}>>} keypoints
 *
 * @typedef {Object} PoseEstimator
 * Registered only with `locality: 'local'`; no remote kind can be registered.
 * @property {() => Promise<void>} load
 * @property {(frame: {width: number, height: number, jpeg: Buffer}, opts?: {signal?: AbortSignal}) => Promise<Person[]>} detect
 * @property {() => Promise<void>} close
 */

import { registry, registerProvider } from './registry.js'

import './transcriber/whisper-local.js'
import './transcriber/shared-folder.js'

export { registerProvider }

await import('./model/cloud-openai-compatible.js')
await import('./model/local-openai-compatible.js')
// ONNX pose kinds import onnxruntime-node and sharp lazily, on `load()`.
await import('./pose/onnx-movenet-multipose.js')
await import('./pose/onnx-yolo-pose.js')
await import('./pose/onnx-rtmpose.js')

/**
 * Locality of a registered kind, or undefined when the kind is unknown.
 * @param {'transcriber'|'model'} type
 * @param {string} kind
 * @returns {'local'|'remote'|undefined}
 */
export function providerLocality(type, kind) {
    return registry[type]?.get(kind)?.locality
}

/**
 * Config validation helper: returns a list of problems for a transcriber kind.
 * A transcriber must be registered and flagged `locality: 'local'`.
 * @param {string} kind
 * @returns {string[]}
 */
export function validateTranscriberKind(kind) {
    const factory = registry.transcriber.get(kind)
    if (!factory) return [`transcriber.kind: unknown kind '${kind}'`]
    if (factory.locality !== 'local') {
        return [`transcriber.kind: '${kind}' is not a local provider`]
    }
    return []
}

/**
 * Config validation helper: returns a list of problems for a pose estimator
 * kind. It must be registered and flagged `locality: 'local'`.
 * @param {string} kind
 * @returns {string[]}
 */
export function validatePoseKind(kind) {
    const factory = registry.pose.get(kind)
    if (!factory) return [`poseEstimator.kind: unknown kind '${kind}'`]
    if (factory.locality !== 'local') {
        return [`poseEstimator.kind: '${kind}' is not a local provider`]
    }
    return []
}

/**
 * Build a provider from configuration.
 * @param {'transcriber'|'model'|'pose'} type
 * @param {{kind: string, options?: object}} spec
 * @param {object} [deps]
 */
export function createProvider(type, { kind, options = {} } = {}, deps = {}) {
    const kinds = registry[type]
    if (!kinds) throw new Error(`Unknown provider type: ${String(type)}`)
    const factory = kinds.get(kind)
    if (!factory) throw new Error(`Unknown ${type} provider kind: ${kind}`)
    if (type === 'transcriber' && factory.locality !== 'local') {
        throw new Error(`Transcriber provider '${kind}' is not local`)
    }
    if (type === 'pose' && factory.locality !== 'local') {
        throw new Error(`Pose provider '${kind}' is not local`)
    }
    return factory.create(options, deps)
}

if (process.env.NODE_ENV === 'test') {
    await import('./model/fake.js')
    await import('./model/fake-remote.js')
    await import('./transcriber/fake.js')
    await import('./pose/fake.js')
}
