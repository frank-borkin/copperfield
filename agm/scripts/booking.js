// Operator CLI: npm run agm:booking -- --instance 0 --team-size 6
//               npm run agm:booking -- --instance 0 --show
//               npm run agm:booking -- --instance 0 --clear
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'
import { createBookings } from '../src/gesture/bookings.js'
import { dbPathFor } from '../src/cliCommon.js'
export function parseArgs(argv) {
    const out = {}
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]
        if (a === '--instance') out.instance = Number(argv[++i])
        else if (a === '--team-size') out.teamSize = Number(argv[++i])
        else if (a === '--clear') out.clear = true
        else if (a === '--show') out.show = true
        else if (a === '--db') out.db = argv[++i]
        else throw new Error(`unknown argument '${a}'`)
    }
    if (!Number.isInteger(out.instance) || out.instance < 0) throw new Error('--instance must be a non-negative integer')
    if (out.teamSize !== undefined && (!Number.isInteger(out.teamSize) || out.teamSize < 1)) {
        throw new Error('--team-size must be a positive integer')
    }
    const actions = [out.teamSize !== undefined, out.clear, out.show].filter(Boolean).length
    if (actions !== 1) throw new Error('give exactly one of --team-size <n>, --clear or --show')
    return out
}
function main() {
    const args = parseArgs(process.argv.slice(2))
    const db = new Database(dbPathFor(args), { fileMustExist: true })
    const bookings = createBookings({ db })
    if (args.teamSize !== undefined) {
        bookings.set(args.instance, args.teamSize)
        console.log(`instance ${args.instance}: team size ${args.teamSize}`)
    } else if (args.clear) {
        bookings.clear(args.instance)
        console.log(`instance ${args.instance}: team size cleared`)
    } else {
        const v = bookings.get(args.instance)
        console.log(`instance ${args.instance}: ${v === null ? 'no team size set' : `team size ${v}`}`)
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
