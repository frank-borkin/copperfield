import { registerProvider } from '../registry.js'
import { buildMessages } from '../prompt.js'
import { parseAssessment } from '../assessment.js'
import { createGuardedTransport } from '../../localHostGuard.js'

const DEFAULT_TIMEOUT_MS = 30000

/**
 * Chat-completions provider for a Local_Model. Every request goes through the
 * guarded transport, which only reaches allowlisted hosts with local addresses.
 * There is no vision flag: images are attached only when `request.visionEnabled`
 * is true, so Text_Only_Mode needs no vision model name.
 *
 * @param {{endpoint?: string, model?: string, apiKey?: string, timeoutMs?: number, allowlist?: string[]}} options
 * @param {{transport?: {post: Function}, env?: object, lookup?: Function}} [deps]
 */
export function createLocalOpenAiCompatible(options = {}, deps = {}) {
    const env = deps.env ?? process.env
    const endpoint = String(options.endpoint ?? '').replace(/\/+$/, '')
    const model = options.model
    const apiKey = options.apiKey ?? env.LOCAL_MODEL_API_KEY
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

    let url
    try {
        url = new URL(`${endpoint}/chat/completions`)
    } catch {
        throw new Error('localModel.endpoint: not a valid URL')
    }
    if (typeof model !== 'string' || model === '') {
        throw new Error('localModel.model: required')
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error('localModel.timeoutMs: must be a positive number')
    }
    const transport =
        deps.transport ??
        createGuardedTransport({
            allowlist: options.allowlist ?? [],
            ...(deps.lookup ? { lookup: deps.lookup } : {}),
        })

    const scrub = (text) =>
        typeof apiKey === 'string' && apiKey !== ''
            ? String(text).split(apiKey).join('[REDACTED]')
            : String(text)

    return {
        async assess(request, { signal } = {}) {
            const timeout = AbortSignal.timeout(timeoutMs)
            const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
            const headers = {}
            if (typeof apiKey === 'string' && apiKey !== '') {
                headers.authorization = `Bearer ${apiKey}`
            }
            let result
            try {
                result = await transport.post(
                    url.href,
                    {
                        model,
                        temperature: 0,
                        stream: false,
                        messages: buildMessages(request),
                    },
                    { signal: combined, headers }
                )
            } catch (err) {
                if (timeout.aborted) {
                    throw new Error(`Local model timed out after ${timeoutMs} ms`)
                }
                if (err?.name === 'BlockedRequestError') throw err
                throw new Error(`Local model request failed: ${scrub(err?.message)}`)
            }
            if (result.status < 200 || result.status >= 300) {
                throw new Error(`Local model returned HTTP ${result.status}`)
            }
            let body
            try {
                body = JSON.parse(result.bodyText)
            } catch {
                throw new Error('Local model reply is not valid JSON')
            }
            return parseAssessment(
                body?.choices?.[0]?.message?.content,
                request.tickItems
            )
        },
    }
}

registerProvider('model', 'local-openai-compatible', {
    locality: 'local',
    create: (options, deps) => createLocalOpenAiCompatible(options, deps),
})
