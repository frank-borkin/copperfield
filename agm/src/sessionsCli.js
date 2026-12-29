// Operator CLI: npm run agm:sessions -- --instance 0 --since 2h
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'
import { parseSince } from './logCli.js'
import { dbPathFor } from './cliCommon.js'

export function parseArgs(argv) {
    const out = {}
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]
        if (a === '--instance') out.instance = Number(argv[++i])
        else if (a === '--since') out.since = argv[++i]
        else if (a === '--db') out.db = argv[++i]
        else throw new Error(`unknown argument '${a}'`)
    }
    if (out.instance !== undefined && (!Number.isInteger(out.instance) || out.instance < 0)) {
        throw new Error('--instance must be a non-negative integer')
    }
    return out
}

function main() {
    const args = parseArgs(process.argv.slice(2))
    const db = new Database(dbPathFor(args), { readonly: true, fileMustExist: true })
    const from = args.since ? parseSince(args.since) : '0000-01-01T00:00:00.000Z'
    const rows = db
        .prepare(
            `SELECT session_id, instance, started_at, ended_at, erased_at FROM sessions
             WHERE started_at >= ? AND (? IS NULL OR instance = ?) ORDER BY started_at, rowid`
        )
        .all(from, args.instance ?? null, args.instance ?? null)
    for (const r of rows) {
        console.log(
            [r.session_id, `instance=${r.instance}`, `started=${r.started_at}`, `ended=${r.ended_at ?? 'open'}`, r.erased_at ? `erased=${r.erased_at}` : null]
                .filter(Boolean)
                .join(' | ')
        )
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
