/**
 * Loads and validates the active Calibration of one instance (Requirements 34.6, 39.3, 39.4, 39.7).
 *
 * `peek` reads only the small `index.json`, so the AGM can notice a new version on disk every
 * tick. `load` reads the active version, validates it against the Game_Config's Tick_Items and
 * the files it references, and builds the Drift_Reference_Area patch. Nothing here is sent
 * anywhere: the result stays in memory in the AGM process.
 */
import nodeFs from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { validateCalibration } from './validate.js'
import { loadSharp, lumaOf } from '../region/imaging.js'
import { ANALYSIS_WIDTH } from '../region/drift.js'

const PATH_RE = /^([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/

/** @returns {{instanceId:string, cameraId:string}|null} from `regionVision.calibration`, e.g. `0/default` */
export function parseCalibrationPath(path) {
    const m = PATH_RE.exec(String(path ?? ''))
    return m ? { instanceId: m[1], cameraId: m[2] } : null
}

/**
 * Reference patch for the drift check: the stored crop of the Drift_Reference_Area as a luma
 * image, with its top-left position in the 160 px wide analysis image.
 * @returns {Promise<{x:number,y:number,w:number,h:number,luma:Uint8Array}|null>}
 */
export async function buildDriftPatch(bytes, calibration, { sharp } = {}) {
    const rect = calibration?.driftReference?.rect
    const frame = calibration?.frame
    if (!rect || !frame?.width || !frame?.height) return null
    const W = ANALYSIS_WIDTH
    const H = Math.max(1, Math.round((W * frame.height) / frame.width))
    const x = Math.round(rect.x * W)
    const y = Math.round(rect.y * H)
    const w = Math.max(3, Math.round(rect.w * W))
    const h = Math.max(3, Math.round(rect.h * H))
    if (x < 0 || y < 0 || x + w > W || y + h > H) return null
    const lib = sharp ?? (await loadSharp())
    const { data, info } = await lib(bytes)
        .resize({ width: w, height: h, fit: 'fill' })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
    return { x, y, w, h, luma: lumaOf(data, info.width * info.height) }
}

/**
 * @param {Object} o
 * @param {ReturnType<import('./store.js').createCalibrationStore>} o.store
 * @param {typeof nodeFs} [o.fs]
 * @param {() => number} [o.clock]
 * @param {(bytes: Buffer, calibration: object) => Promise<object|null>} [o.driftPatch]
 */
export function createCalibrationLoader({
    store,
    fs = nodeFs,
    clock = Date.now,
    driftPatch = buildDriftPatch,
}) {
    const files = {
        exists: (p) => fs.existsSync(p),
        sha256: (p) =>
            createHash('sha256').update(fs.readFileSync(p)).digest('hex'),
    }
    return {
        /**
         * Active version id for the path: a string, null when none is saved, or `unreadable`.
         * @returns {string|null}
         */
        peek(path) {
            const p = parseCalibrationPath(path)
            if (!p) return 'unreadable'
            try {
                return store.readIndex(p.instanceId, p.cameraId).active ?? null
            } catch {
                return 'unreadable'
            }
        },
        /**
         * @param {string} path
         * @param {{ tickItems: string[], cfg: object }} opts
         * @returns {Promise<{ calibration: object|null, validation: {ok:boolean, errors:string[]}|null, driftPatch: object|null, version: string|null }>}
         *   `calibration` is null when none is saved. An unreadable or invalid one comes back with
         *   `validation.ok` false and an empty Region list, so no Region can be acted on.
         */
        async load(path, { tickItems, cfg }) {
            const p = parseCalibrationPath(path)
            const broken = (errors, version = null) => ({
                calibration: { regions: [], version },
                validation: { ok: false, errors },
                driftPatch: null,
                version,
            })
            if (!p)
                return broken([
                    'regionVision.calibration must look like <instanceId>/<cameraId>',
                ])
            let active
            try {
                active = store.readIndex(p.instanceId, p.cameraId).active
            } catch {
                return broken(['the Calibration index could not be read'])
            }
            if (!active)
                return {
                    calibration: null,
                    validation: null,
                    driftPatch: null,
                    version: null,
                }
            let loaded
            try {
                loaded = store.load(p.instanceId, p.cameraId, active)
            } catch {
                return broken(
                    ['the active Calibration could not be read'],
                    active
                )
            }
            if (!loaded.ok)
                return broken(
                    loaded.errors ?? ['the active Calibration is malformed'],
                    active
                )
            let validation
            try {
                validation = validateCalibration(loaded.calibration, {
                    tickItems,
                    cfg,
                    now: clock(),
                    load: { baseDir: loaded.baseDir, files },
                })
            } catch {
                return broken(
                    ['the active Calibration could not be validated'],
                    active
                )
            }
            let patch = null
            const ref = loaded.calibration.driftReference
            if (validation.ok && ref?.image && !ref.expired) {
                try {
                    patch = await driftPatch(
                        fs.readFileSync(join(loaded.baseDir, ref.image)),
                        loaded.calibration
                    )
                } catch {
                    patch = null // no drift reference: the drift check is skipped, not the Calibration
                }
            }
            return {
                calibration: loaded.calibration,
                validation,
                driftPatch: patch,
                version: active,
            }
        },
    }
}
