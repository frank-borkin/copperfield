import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto'
import nodeFs from 'node:fs'
/**
 * Operator accounts for the Calibration_Tool (Requirements 35.7, 35.8).
 *
 * `operatorsFile` is untracked JSON: an array of `{ name, salt, scryptHash }` (hex strings),
 * or `{ operators: [...] }`. Tokens are never stored. A check hashes the presented token with
 * the stored salt and compares with `timingSafeEqual`. An unknown name still runs one scrypt
 * against a dummy record, so response time does not reveal which names exist.
 */
export const KEY_LENGTH = 64
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const MAX_TOKEN_LENGTH = 1024
function derive(token, salt) {
    return new Promise((resolve, reject) => {
        scrypt(Buffer.from(String(token), 'utf8'), salt, KEY_LENGTH, SCRYPT_PARAMS, (err, key) => (err ? reject(err) : resolve(key)))
    })
}
/** Hash a token with a fresh random salt. Returns `{ salt, scryptHash }` as hex strings. */
export async function hashToken(token, { salt = randomBytes(16) } = {}) {
    const key = await derive(token, salt)
    return { salt: salt.toString('hex'), scryptHash: key.toString('hex') }
}
/** True when `token` matches the record. Never throws on malformed records. */
export async function verifyToken(token, record) {
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return false
    let salt
    let expected
    try {
        salt = Buffer.from(String(record?.salt ?? ''), 'hex')
        expected = Buffer.from(String(record?.scryptHash ?? ''), 'hex')
    } catch {
        return false
    }
    if (salt.length === 0 || expected.length !== KEY_LENGTH) return false
    const actual = await derive(token, salt)
    return timingSafeEqual(actual, expected)
}
function wellFormed(r) {
    return (
        r !== null &&
        typeof r === 'object' &&
        typeof r.name === 'string' &&
        r.name.length > 0 &&
        /^[0-9a-f]+$/i.test(String(r.salt ?? '')) &&
        /^[0-9a-f]+$/i.test(String(r.scryptHash ?? '')) &&
        String(r.scryptHash).length === KEY_LENGTH * 2
    )
}
/**
 * Build an operator set from records. Malformed records are dropped.
 * @param {Array<{name:string, salt:string, scryptHash:string}>} records
 */
export function createOperators(records) {
    const list = (Array.isArray(records) ? records : []).filter(wellFormed)
    const byName = new Map(list.map((r) => [r.name, r]))
    const dummy = { salt: randomBytes(16).toString('hex'), scryptHash: randomBytes(KEY_LENGTH).toString('hex') }
    return {
        count: byName.size,
        /** Resolves with the operator name on success, or null. */
        async authenticate(name, token) {
            const record = typeof name === 'string' ? byName.get(name) : undefined
            const ok = await verifyToken(token, record ?? dummy)
            return record && ok ? record.name : null
        },
    }
}
/** Read the operators file. A missing, unreadable or malformed file gives an empty set. */
export function loadOperators(file, { fs = nodeFs } = {}) {
    try {
        const parsed = JSON.parse(String(fs.readFileSync(file)))
        return createOperators(Array.isArray(parsed) ? parsed : parsed?.operators)
    } catch {
        return createOperators([])
    }
}
