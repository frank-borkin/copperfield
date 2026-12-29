/**
 * Versioned Calibration store (Requirements 34.1, 35.5, 39.2, 39.8, 35.4).
 *
 * Layout: <dir>/<instanceId>/<cameraId>/index.json, v0001.json and a v0001/ directory of
 * reference images per version. Saves write the version under temporary names, rename
 * them into place, then rewrite index.json through a temporary file and rename. Any
 * failure leaves index.json and every earlier version as they were.
 */

import nodeFs from 'node:fs'
import { join, isAbsolute, normalize, sep } from 'node:path'
import { serialise, parse, versionId, versionNumber } from './schema.js'
import { validateCalibration } from './validate.js'

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/

/** The file-system operations the store uses. Replace it in tests to inject I/O errors. */
export const defaultFs = {
    mkdirSync: (p) => nodeFs.mkdirSync(p, { recursive: true }),
    writeFileSync: (p, data) => nodeFs.writeFileSync(p, data),
    readFileSync: (p) => nodeFs.readFileSync(p),
    renameSync: (p, q) => nodeFs.renameSync(p, q),
    rmSync: (p) => nodeFs.rmSync(p, { recursive: true, force: true }),
    existsSync: (p) => nodeFs.existsSync(p),
    readdirSync: (p) => nodeFs.readdirSync(p),
}

function segment(value, what) {
    const s = String(value)
    if (!SAFE_SEGMENT.test(s)) throw new Error(`${what} must contain only letters, digits, '_' and '-'`)
    return s
}

function safeRelative(rel) {
    const n = normalize(String(rel))
    if (!rel || isAbsolute(n) || n === '..' || n.startsWith('..' + sep) || n.split(sep).includes('..')) {
        throw new Error(`reference path '${rel}' must stay inside the version directory`)
    }
    return n
}

export function createCalibrationStore({ dir, fs = defaultFs, clock = Date.now } = {}) {
    if (!dir) throw new Error('dir is required')

    const camDir = (instanceId, cameraId) => join(dir, segment(instanceId, 'instanceId'), segment(cameraId, 'cameraId'))

    function readIndex(cd) {
        const p = join(cd, 'index.json')
        if (!fs.existsSync(p)) return { active: null, versions: [] }
        const idx = JSON.parse(String(fs.readFileSync(p)))
        return { active: idx.active ?? null, versions: Array.isArray(idx.versions) ? idx.versions : [] }
    }

    function writeAtomic(path, text, tag) {
        const tmp = `${path}.${tag}.tmp`
        fs.writeFileSync(tmp, text)
        fs.renameSync(tmp, path)
    }

    function writeIndex(cd, idx, tag) {
        writeAtomic(join(cd, 'index.json'), JSON.stringify(idx, null, 4) + '\n', tag)
    }

    function nextVersionNumber(cd, idx) {
        let max = 0
        for (const v of idx.versions) max = Math.max(max, versionNumber(v.id) ?? 0)
        // Also skip numbers whose files exist but never reached the index.
        if (fs.existsSync(cd)) {
            for (const name of fs.readdirSync(cd)) {
                const m = /^(v\d+)(\.json)?$/.exec(name)
                if (m) max = Math.max(max, versionNumber(m[1]) ?? 0)
            }
        }
        return max + 1
    }

    /** Read-only. Returns the index, or `{ active: null, versions: [] }` when nothing is saved. */
    function readIndexFor(instanceId, cameraId) {
        return readIndex(camDir(instanceId, cameraId))
    }

    /** Read one version. Returns `{ ok, calibration, baseDir }` or `{ ok: false, errors }`. */
    function load(instanceId, cameraId, version) {
        const cd = camDir(instanceId, cameraId)
        const p = join(cd, `${version}.json`)
        if (!fs.existsSync(p)) return { ok: false, errors: [`${version}.json does not exist`] }
        const r = parse(String(fs.readFileSync(p)))
        if (!r.ok) return r
        return { ok: true, calibration: r.calibration, baseDir: join(cd, version) }
    }

    /** Read the active version, or `{ ok: false, errors }` when there is none. */
    function loadActive(instanceId, cameraId) {
        const idx = readIndexFor(instanceId, cameraId)
        if (!idx.active) return { ok: false, errors: ['no active calibration'] }
        return { ...load(instanceId, cameraId, idx.active), version: idx.active }
    }

    /**
     * Save a new version. `files` is a list of `{ path, bytes }`, with `path` relative to the
     * version directory (for example `r1/locked.jpg`). Returns `{ ok: true, version }`, or
     * `{ ok: false, issues }` when validation fails. An I/O error is thrown after cleanup.
     */
    function save(instanceId, cameraId, calibration, { tickItems, cfg, files = [] } = {}) {
        const cd = camDir(instanceId, cameraId)
        const rels = files.map((f) => safeRelative(f.path))
        const now = clock()
        const idx = readIndex(cd)
        const n = nextVersionNumber(cd, idx)
        const id = versionId(n)
        const previous = idx.active
        const cal = { ...calibration, version: id, previousVersion: previous, instanceId: Number.isInteger(+instanceId) ? Number(instanceId) : instanceId }

        const result = validateCalibration(cal, { tickItems, cfg, now })
        if (!result.ok) return { ok: false, issues: result.issues }
        const text = serialise(cal)

        const tag = `${id}.${now}`
        const tmpDir = join(cd, `.tmp-${tag}`)
        const tmpJson = join(cd, `.tmp-${tag}.json`)
        const finalDir = join(cd, id)
        const finalJson = join(cd, `${id}.json`)
        let dirMoved = false
        let jsonMoved = false
        try {
            fs.mkdirSync(tmpDir)
            files.forEach((f, i) => {
                const target = join(tmpDir, rels[i])
                fs.mkdirSync(join(target, '..'))
                fs.writeFileSync(target, f.bytes)
            })
            fs.writeFileSync(tmpJson, text)
            fs.renameSync(tmpDir, finalDir)
            dirMoved = true
            fs.renameSync(tmpJson, finalJson)
            jsonMoved = true
            const savedAt = new Date(now).toISOString()
            const versions = idx.versions.map((v) => (v.id === previous && !v.supersededAt ? { ...v, supersededAt: savedAt } : v))
            versions.push({ id, savedAt, supersededAt: null })
            writeIndex(cd, { active: id, versions }, tag)
        } catch (err) {
            for (const p of [tmpDir, tmpJson, join(cd, `index.json.${tag}.tmp`)]) safeRemove(p)
            if (dirMoved) safeRemove(finalDir)
            if (jsonMoved) safeRemove(finalJson)
            throw err
        }
        return { ok: true, version: id }
    }

    function safeRemove(p) {
        try {
            fs.rmSync(p)
        } catch {
            // Best effort: the index was not changed, so a leftover file is unreferenced.
        }
    }

    /**
     * Delete the reference images of superseded versions once `frameRetentionSec` has passed
     * since they were superseded, and mark their references `expired: true`. The active
     * version is never touched. Returns the list of `{ instanceId, cameraId, version }` expired.
     */
    function sweep(now, frameRetentionSec) {
        const expired = []
        if (!fs.existsSync(dir)) return expired
        for (const inst of fs.readdirSync(dir)) {
            const instDir = join(dir, inst)
            if (!fs.existsSync(join(instDir, '.'))) continue
            let cams
            try {
                cams = fs.readdirSync(instDir)
            } catch {
                continue
            }
            for (const cam of cams) {
                const cd = join(instDir, cam)
                if (!fs.existsSync(join(cd, 'index.json'))) continue
                const idx = readIndex(cd)
                let changed = false
                for (const v of idx.versions) {
                    if (v.id === idx.active || !v.supersededAt || v.expired) continue
                    if (now - Date.parse(v.supersededAt) < frameRetentionSec * 1000) continue
                    const jsonPath = join(cd, `${v.id}.json`)
                    if (fs.existsSync(jsonPath)) {
                        const r = parse(String(fs.readFileSync(jsonPath)))
                        if (r.ok) {
                            const c = r.calibration
                            for (const region of c.regions) for (const s of region.states ?? []) if (s.reference) s.reference.expired = true
                            if (c.driftReference?.image) c.driftReference.expired = true
                            writeAtomic(jsonPath, JSON.stringify(c, null, 4) + '\n', `sweep.${now}`)
                        }
                    }
                    v.expired = true
                    changed = true
                    expired.push({ instanceId: inst, cameraId: cam, version: v.id })
                }
                if (changed) {
                    writeIndex(cd, idx, `sweep.${now}`)
                    for (const e of expired) {
                        if (e.instanceId === inst && e.cameraId === cam) safeRemove(join(cd, e.version))
                    }
                }
            }
        }
        return expired
    }

    return { readIndex: readIndexFor, load, loadActive, save, sweep }
}
