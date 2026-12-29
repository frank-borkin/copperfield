/**
 * Provider registry storage. Kept separate from index.js so test doubles can
 * register themselves without a circular import.
 */

export const PROVIDER_TYPES = ['transcriber', 'model', 'pose']

export const registry = {
    transcriber: new Map(),
    model: new Map(),
    pose: new Map(),
}

/**
 * @typedef {Object} ProviderFactory
 * @property {'local'|'remote'} locality
 * @property {(options: object, deps?: object) => object} create
 */

/**
 * Register a provider factory.
 * @param {'transcriber'|'model'|'pose'} type
 * @param {string} kind
 * @param {ProviderFactory} factory
 */
export function registerProvider(type, kind, factory) {
    const kinds = registry[type]
    if (!kinds) throw new Error(`Unknown provider type: ${String(type)}`)
    if (typeof kind !== 'string' || kind === '') {
        throw new Error('Provider kind must be a non-empty string')
    }
    if (!factory || typeof factory.create !== 'function') {
        throw new Error(`Provider ${type}/${kind} needs a create function`)
    }
    if (factory.locality !== 'local' && factory.locality !== 'remote') {
        throw new Error(
            `Provider ${type}/${kind} must declare locality 'local' or 'remote'`
        )
    }
    if (type === 'pose' && factory.locality !== 'local') {
        throw new Error(
            `Pose provider '${kind}' must be local; no remote pose kind can be registered`
        )
    }
    kinds.set(kind, factory)
}
