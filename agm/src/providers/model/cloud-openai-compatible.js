import { registerProvider } from '../registry.js'
import { buildMessages } from '../prompt.js'
import { parseAssessment } from '../assessment.js'

const DEFAULT_ENDPOINT = 'https://api.openai.com/v1'
const DEFAULT_TIMEOUT_MS = 15000

/**
 * HTTPS chat-completions provider for a remote Cloud_Model. Build it only in
 * Cloud_Mode, after the privacy and transfer checks have passed.
 *
 * @param {{endpoint?: string, model?: string, apiKey?: string, timeoutMs?: number}} options
 * @param {{fetch?: typeof fetch, env?: object}} [deps]
 */
export function createCloudOpenAiCompatible(options = {}, deps = {}) {
    const env = deps.env ?? process.env
    const doFetch = deps.fetch ?? globalThis.fetch
    const endpoint = String(options.endpoint ?? DEFAULT_ENDPOINT).replace(
        /\/+$/,
        ''
    )
    const model = options.model
    const apiKey = options.apiKey ?? env.CLOUD_MODEL_API_KEY
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

    let url
    try {
        url = new URL(`${endpoint}/chat/completions`)
    } catch {
        throw new Error('cloudModel.options.endpoint: not a valid URL')
    }
    if (url.protocol !== 'https:') {
        throw new Error('cloudModel.options.endpoint: must use https')
    }
    if (url.username || url.password) {
        throw new Error('cloudModel.options.endpoint: must not contain credentials')
    }
    if (typeof model !== 'string' || model === '') {
        throw new Error('cloudModel.options.model: required')
    }
    if (typeof apiKey !== 'string' || apiKey === '') {
        throw new Error('CLOUD_MODEL_API_KEY: required')
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error('cloudModel.timeoutMs: must be a positive number')
    }

    const scrub = (text) => String(text).split(apiKey).join('[REDACTED]')

    return {
        async assess(request, { signal } = {}) {
            const timeout = AbortSignal.timeout(timeoutMs)
            const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
            let response
            try {
                response = await doFetch(url, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        authorization: `Bearer ${apiKey}`,
                    },
                    body: JSON.stringify({
                        model,
                        temperature: 0,
                        stream: false,
                        messages: buildMessages(request),
                    }),
                    signal: combined,
                    redirect: 'error',
                })
            } catch (err) {
                if (timeout.aborted) {
                    throw new Error(`Cloud model timed out after ${timeoutMs} ms`)
                }
                throw new Error(`Cloud model request failed: ${scrub(err.message)}`)
            }
            if (!response.ok) {
                throw new Error(`Cloud model returned HTTP ${response.status}`)
            }
            let body
            try {
                body = await response.json()
            } catch {
                throw new Error('Cloud model reply is not valid JSON')
            }
            return parseAssessment(
                body?.choices?.[0]?.message?.content,
                request.tickItems
            )
        },
    }
}

registerProvider('model', 'cloud-openai-compatible', {
    locality: 'remote',
    create: (options, deps) => createCloudOpenAiCompatible(options, deps),
})
