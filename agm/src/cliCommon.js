import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

export function projectRoot() {
    return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
}
export function dbPathFor(args) {
    return args.db || process.env.AGM_DB || resolve(projectRoot(), 'config', 'agm.db')
}
