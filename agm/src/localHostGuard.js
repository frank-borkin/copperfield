import dns from 'node:dns'
import nodeHttp from 'node:http'
import nodeHttps from 'node:https'
import { isIP } from 'node:net'

/**
 * Pure address helpers for Local_Mode (Requirements 21.1, 21.3, 21.5).
 * The guarded transport for Local_Mode requests follows below (Requirements 21.2 to 21.4, 21.6).
 */

function parseIPv4(s) {
    const parts = s.split('.')
    if (parts.length !== 4) return null
    const out = []
    for (const p of parts) {
        if (!/^\d{1,3}$/.test(p)) return null
        const n = Number(p)
        if (n > 255) return null
        out.push(n)
    }
    return out
}

/** Returns eight 16-bit groups, or null when malformed. */
function parseIPv6(s) {
    if (isIP(s) !== 6) return null
    let text = s
    const lastColon = text.lastIndexOf(':')
    const tail = text.slice(lastColon + 1)
    if (tail.includes('.')) {
        const v4 = parseIPv4(tail)
        if (!v4) return null
        const hex = (a, b) => ((a << 8) | b).toString(16)
        text = text.slice(0, lastColon + 1) + hex(v4[0], v4[1]) + ':' + hex(v4[2], v4[3])
    }
    const halves = text.split('::')
    if (halves.length > 2) return null
    const head = halves[0] === '' ? [] : halves[0].split(':')
    const rest = halves.length === 2 ? (halves[1] === '' ? [] : halves[1].split(':')) : []
    let groups
    if (halves.length === 2) {
        const fill = 8 - head.length - rest.length
        if (fill < 1) return null
        groups = [...head, ...Array(fill).fill('0'), ...rest]
    } else groups = head
    if (groups.length !== 8) return null
    const nums = groups.map((g) => (/^[0-9a-fA-F]{1,4}$/.test(g) ? parseInt(g, 16) : NaN))
    return nums.some(Number.isNaN) ? null : nums
}

function localIPv4(o) {
    return (
        o[0] === 127 ||
        o[0] === 10 ||
        (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
        (o[0] === 192 && o[1] === 168)
    )
}

/**
 * True for IPv4 127/8, 10/8, 172.16/12, 192.168/16 and IPv6 ::1 and fc00::/7.
 * IPv4-mapped IPv6 is unwrapped first. Link-local, unspecified, multicast, CGNAT,
 * public and malformed input return false.
 * @param {string} ip
 * @returns {boolean}
 */
export function isLocalAddress(ip) {
    if (typeof ip !== 'string') return false
    const kind = isIP(ip)
    if (kind === 4) {
        const o = parseIPv4(ip)
        return o !== null && localIPv4(o)
    }
    if (kind === 6) {
        const g = parseIPv6(ip)
        if (!g) return false
        const mapped = g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff
        if (mapped) {
            return localIPv4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255])
        }
        if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true
        return (g[0] & 0xfe00) === 0xfc00
    }
    return false
}

/**
 * Normalises a URL host or allowlist entry: trimmed, lower-cased, brackets and one trailing
 * dot removed, IPv6 literals put in canonical compressed form.
 * @param {string} host
 * @returns {string}
 */
export function normalizeHost(host) {
    let h = String(host ?? '').trim().toLowerCase()
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1)
    if (isIP(h) === 6) {
        try {
            h = new URL(`http://[${h}]/`).hostname.slice(1, -1)
        } catch {
            /* keep as is */
        }
        return h
    }
    if (h.endsWith('.')) h = h.slice(0, -1)
    return h
}

/**
 * Exact match of the normalised host against the normalised allowlist. No wildcards.
 * @param {string} host
 * @param {string[]} allowlist
 * @returns {boolean}
 */
export function hostAllowed(host, allowlist) {
    if (!Array.isArray(allowlist)) return false
    const h = normalizeHost(host)
    if (h === '') return false
    return allowlist.some((entry) => typeof entry === 'string' && normalizeHost(entry) === h)
}

/** Thrown when a request is refused by the guard. `host` is the blocked host. */
export class BlockedRequestError extends Error {
    /**
     * @param {string} host
     * @param {'not_allowlisted'|'non_local_address'|'redirect'|'bad_url'} cause
     */
    constructor(host, cause) {
        super(`blocked request to "${host}": ${cause}`)
        this.name = 'BlockedRequestError'
        this.host = host
        this.cause = cause
    }
}

function hostOf(location, base) {
    try {
        return normalizeHost(new URL(location, base).hostname)
    } catch {
        return ''
    }
}

/**
 * Builds a transport that posts JSON only to allowlisted hosts whose resolved addresses are all
 * local. The socket connects to an address from the verified set. Redirects are never followed.
 * Environment proxy variables are ignored because node:http does not read them.
 * @param {{ allowlist: string[], lookup?: Function, http?: object, https?: object }} opts
 */
export function createGuardedTransport({
    allowlist,
    lookup = dns.lookup,
    http = nodeHttp,
    https = nodeHttps,
}) {
    function post(url, jsonBody, { signal, headers } = {}) {
        return new Promise((resolve, reject) => {
            let parsed
            try {
                parsed = new URL(String(url))
            } catch {
                reject(new BlockedRequestError('', 'bad_url'))
                return
            }
            const host = normalizeHost(parsed.hostname)
            if (
                (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
                parsed.username !== '' ||
                parsed.password !== '' ||
                host === ''
            ) {
                reject(new BlockedRequestError(host, 'bad_url'))
                return
            }
            if (!hostAllowed(host, allowlist)) {
                reject(new BlockedRequestError(host, 'not_allowlisted'))
                return
            }
            const literal = isIP(host) !== 0
            if (literal && !isLocalAddress(host)) {
                reject(new BlockedRequestError(host, 'non_local_address'))
                return
            }
            if (signal?.aborted) {
                reject(signal.reason ?? new Error('aborted'))
                return
            }

            let blocked = null
            const guardedLookup = (hostname, options, callback) => {
                if (typeof options === 'function') {
                    callback = options
                    options = {}
                }
                const wantAll = Boolean(options && options.all)
                const family = options && options.family ? options.family : 0
                lookup(hostname, { all: true, family }, (err, addresses) => {
                    if (err) return callback(err)
                    const list = Array.isArray(addresses)
                        ? addresses
                        : [{ address: addresses, family: isIP(addresses) }]
                    if (list.length === 0) return callback(new Error(`no address for ${hostname}`))
                    if (!list.every((a) => a && isLocalAddress(a.address))) {
                        blocked = new BlockedRequestError(host, 'non_local_address')
                        return callback(blocked)
                    }
                    if (wantAll) return callback(null, list)
                    return callback(null, list[0].address, list[0].family || isIP(list[0].address))
                })
            }

            const payload = Buffer.from(JSON.stringify(jsonBody ?? null), 'utf8')
            const lib = parsed.protocol === 'https:' ? https : http
            const reqHeaders = {
                ...(headers || {}),
                'content-type': 'application/json',
                'content-length': String(payload.length),
            }
            let req
            const fail = (e) => reject(blocked ?? e)
            try {
                req = lib.request(
                    {
                        protocol: parsed.protocol,
                        hostname: literal ? parsed.hostname.replace(/^\[|\]$/g, '') : parsed.hostname,
                        port: parsed.port || undefined,
                        path: `${parsed.pathname}${parsed.search}`,
                        method: 'POST',
                        headers: reqHeaders,
                        lookup: guardedLookup,
                        agent: false,
                        signal,
                    },
                    (res) => {
                        const status = res.statusCode ?? 0
                        if (status >= 300 && status < 400) {
                            const loc = res.headers?.location
                            res.resume()
                            reject(
                                new BlockedRequestError(
                                    loc ? hostOf(loc, parsed) : host,
                                    'redirect'
                                )
                            )
                            return
                        }
                        const chunks = []
                        res.on('data', (c) => chunks.push(Buffer.from(c)))
                        res.on('end', () =>
                            resolve({ status, bodyText: Buffer.concat(chunks).toString('utf8') })
                        )
                        res.on('error', fail)
                    }
                )
            } catch (e) {
                fail(e)
                return
            }
            req.on('error', fail)
            req.end(payload)
        })
    }
    return { post }
}
