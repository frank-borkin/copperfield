// The single operator notification path (design: Staleness, alerts and retention age).
// Each call writes an `agm_alert` Decision_Log row, logs at error level and posts to
// `alertWebhookUrl` when one is configured. The webhook body carries the alert kind, the
// instance number and the time only; `detail` never leaves the host.

/**
 * @param {Object} o
 * @param {{write: Function}} o.decisionLog
 * @param {{current: (instance: number) => string|null}} o.sessions
 * @param {string} [o.webhookUrl]
 * @param {(url: string, init: object) => Promise<any>} [o.fetchFn]
 * @param {{error?: Function, warn?: Function}} [o.logger]
 * @param {() => number} [o.clock]   epoch milliseconds
 * @returns {(kind: string, instance: number, detail?: string) => void}
 */
export function createNotifyOperator({
    decisionLog,
    sessions,
    webhookUrl,
    fetchFn = globalThis.fetch,
    logger = console,
    clock = Date.now,
}) {
    return function notifyOperator(kind, instance, detail) {
        const text = detail == null ? undefined : String(detail).slice(0, 200)
        logger.error?.(`operator alert: ${kind} (instance ${instance})${text ? `: ${text}` : ''}`)

        // agm_alert rows need a session id. Without an open session (for example a retention
        // check at startup) the log line and the webhook still go out.
        const sessionId = sessions.current(instance)
        if (sessionId !== null && sessionId !== undefined) {
            try {
                decisionLog.write({ kind: 'agm_alert', action: kind, text, sessionId, instance, ts: clock() })
            } catch (err) {
                logger.error?.('operator alert could not write the Decision_Log', err)
            }
        }

        if (webhookUrl && typeof fetchFn === 'function') {
            try {
                const p = fetchFn(webhookUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ kind, instance, time: new Date(clock()).toISOString() }),
                })
                Promise.resolve(p).catch((err) => logger.warn?.('operator alert webhook failed', err))
            } catch (err) {
                logger.warn?.('operator alert webhook failed', err)
            }
        }
    }
}
