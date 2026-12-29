// Read-only operator CLI: npm run agm:calibration:check -- --instance 0
// Validates the active Calibration of an instance and prints the issues.
// Exit code 0 when valid, 1 on a usage or load error, 2 when validation finds issues.
import { fileURLToPath } from 'node:url'
import { resolve, isAbsolute } from 'node:path'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createCalibrationStore } from '../src/calibration/store.js'
import { validateCalibration } from '../src/calibration/validate.js'
import { loadConfigFromDisk } from '../src/config.js'
import { projectRoot } from '../src/cliCommon.js'

export function parseArgs(argv) {
    const out = {}
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]
        if (a === '--instance') out.instance = Number(argv[++i])
        else if (a === '--camera') out.camera = argv[++i]
        else if (a === '--dir') out.dir = argv[++i]
        else if (a === '--games') out.games = argv[++i]
        else if (a === '--config-dir') out.configDir = argv[++i]
        else throw new Error(`unknown argument '${a}'`)
    }
    if (!Number.isInteger(out.instance) || out.instance < 0) throw new Error('--instance must be a non-negative integer')
    return out
}

const fileSystem = {
    exists: (p) => existsSync(p),
    sha256: (p) => createHash('sha256').update(readFileSync(p)).digest('hex'),
}

/**
 * Validate the active Calibration. Returns `{ status, lines }` where status is
 * `valid`, `invalid` or `none`.
 */
export function checkActive({ store, instanceId, cameraId, tickItems, cfg, now }) {
    const r = store.loadActive(instanceId, cameraId)
    if (!r.ok) return { status: 'none', lines: [`instance ${instanceId} camera ${cameraId}: ${r.errors.join('; ')}`] }
    const v = validateCalibration(r.calibration, { tickItems, cfg, now, load: { baseDir: r.baseDir, files: fileSystem } })
    if (v.ok) return { status: 'valid', lines: [`instance ${instanceId} camera ${cameraId}: ${r.version} is valid`] }
    return {
        status: 'invalid',
        lines: [
            `instance ${instanceId} camera ${cameraId}: ${r.version} has ${v.issues.length} issue(s)`,
            ...v.issues.map((i) => `  ${i.region ?? '(file)'}: ${i.code}: ${i.message}`),
        ],
    }
}

function main() {
    const args = parseArgs(process.argv.slice(2))
    const root = projectRoot()
    const cfg = args.configDir ? loadConfigFromDisk(process.env, args.configDir) : loadConfigFromDisk(process.env)
    const inst = (cfg.instances ?? []).find((i) => i.instanceId === args.instance)
    if (!inst) throw new Error(`instance ${args.instance} is not in the AGM config`)
    const cameraId = args.camera || inst.cameraId || 'default'
    const dirSetting = args.dir || cfg.calibrationTool?.dir || 'config/agm-calibrations'
    const dir = isAbsolute(dirSetting) ? dirSetting : resolve(root, dirSetting)
    const gamesPath = args.games || resolve(root, 'config', 'games.json')
    const games = JSON.parse(readFileSync(gamesPath, 'utf8'))
    const game = games.find((g) => (g.instances ?? []).some((i) => i.id === args.instance))
    if (!game) throw new Error(`instance ${args.instance} is not in ${gamesPath}`)
    const regionCfg = { ...cfg.regionVision, ...inst.regionVision }
    const store = createCalibrationStore({ dir })
    const r = checkActive({ store, instanceId: args.instance, cameraId, tickItems: game.tickItems ?? {}, cfg: regionCfg, now: Date.now() })
    for (const line of r.lines) console.log(line)
    if (r.status === 'none') process.exit(1)
    if (r.status === 'invalid') process.exit(2)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        main()
    } catch (err) {
        console.error(err.message)
        process.exit(1)
    }
}
