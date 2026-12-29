// Operator CLI: npm run agm:erase -- --session <uuid>
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'
import { createFrameStore } from './frameStore.js'
import { createErasure } from './erasure.js'
import { dbPathFor, projectRoot } from './cliCommon.js'

export function parseArgs(argv) {
    const out = {}
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]
        if (a === '--session') out.session = argv[++i]
        else if (a === '--db') out.db = argv[++i]
        else if (a === '--frames') out.frames = argv[++i]
        else throw new Error(`unknown argument '${a}'`)
    }
    if (!out.session) throw new Error('--session <uuid> is required')
    return out
}

function main() {
    const args = parseArgs(process.argv.slice(2))
    const db = new Database(dbPathFor(args), { fileMustExist: true })
    const framesDir = args.frames || resolve(projectRoot(), 'config', 'agm-frames')
    const frameStore = createFrameStore({ db, dir: framesDir, frameRetentionSec: 0 })
    const erasure = createErasure({ db, frameStore, framesDir })
    const r = erasure.eraseSession({ sessionId: args.session })
    db.close()
    console.log(
        `session ${r.sessionId}: ${r.status}; entries=${r.entriesDeleted} frames=${r.framesDeleted} transcripts=${r.transcriptsDeleted}`
    )
    if (r.status !== 'complete') {
        console.error(`erasure stays open: ${r.failureCode}`)
        process.exit(2)
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        main()
    } catch (err) {
        console.error(err.message)
        process.exit(1)
    }
}
