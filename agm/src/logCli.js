// Operator CLI: npm run agm:log -- --instance 0 --since 2h
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import Database from 'better-sqlite3'

const UNITS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

export function parseSince(text, nowMs = Date.now()) {
    const m = /^(\d+)\s*([smhd])$/.exec(String(text).trim())
    if (!m) throw new Error(`invalid --since '${text}' (use e.g. 90s, 30m, 2h, 1d)`)
    return new Date(nowMs - Number(m[1]) * UNITS[m[2]]).toISOString()
}

export function parseArgs(argv) {
    const out = {}
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]
        if (a === '--instance') out.instance = Number(argv[++i])
        else if (a === '--since') out.since = argv[++i]
        else if (a === '--db') out.db = argv[++i]
        else throw new Error(`unknown argument '${a}'`)
    }
    if (!Number.isInteger(out.instance) || out.instance < 0) throw new Error('--instance <n> is required')
    return out
}

function main() {
    const args = parseArgs(process.argv.slice(2))
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
    const dbPath = args.db || process.env.AGM_DB || resolve(root, 'config', 'agm.db')
    const db = new Database(dbPath, { readonly: true, fileMustExist: true })
    const from = args.since ? parseSince(args.since) : '0000-01-01T00:00:00.000Z'
    const rows = db
        .prepare('SELECT * FROM decisions WHERE instance = ? AND ts >= ? ORDER BY ts, id')
        .all(args.instance, from)
    for (const r of rows) {
        const parts = [r.ts, r.kind]
        if (r.action) parts.push(r.action)
        if (r.item) parts.push(r.item)
        if (r.text) parts.push(JSON.stringify(r.text))
        if (r.reason) parts.push(`reason=${r.reason}`)
        if (r.transcript) parts.push(`transcript=${JSON.stringify(r.transcript)}`)
        if (r.rationale) parts.push(`rationale=${JSON.stringify(r.rationale)}`)
        console.log(parts.join(' | '))
    }
    db.close()
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        main()
    } catch (err) {
        console.error(err.message)
        process.exit(1)
    }
}
