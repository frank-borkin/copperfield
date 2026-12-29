// Path containment for mapped Transcript_Logs (Requirements 25.1, 25.2).
import path from 'node:path'

/** Lexical check: false for absolute, NUL, '..' segment, or a path resolving outside root. */
export function lexicalPathOk(root, rel) {
    if (typeof root !== 'string' || typeof rel !== 'string') return false
    if (root === '' || rel === '') return false
    if (root.includes('\0') || rel.includes('\0')) return false
    if (path.isAbsolute(rel) || path.win32.isAbsolute(rel) || path.posix.isAbsolute(rel)) return false
    if (rel.split(/[\\/]/).includes('..')) return false
    const resolvedRoot = path.resolve(root)
    const target = path.resolve(resolvedRoot, rel)
    return target.startsWith(resolvedRoot + path.sep)
}

function isMissing(err) {
    return err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')
}

/**
 * Runtime check against the real file system.
 * @returns {Promise<{ok:true, realPath:string, realRoot:string} | {ok:false, reason:'lexical'|'outside_root'|'not_a_file'|'missing'}>}
 */
export async function resolveMappedLog(fs, root, rel) {
    if (!lexicalPathOk(root, rel)) return { ok: false, reason: 'lexical' }

    let realRoot
    let realTarget
    try {
        realRoot = await fs.realpath(root)
        realTarget = await fs.realpath(path.resolve(root, rel))
    } catch (err) {
        if (isMissing(err)) return { ok: false, reason: 'missing' }
        throw err
    }

    if (!realTarget.startsWith(realRoot + path.sep)) {
        return { ok: false, reason: 'outside_root' }
    }

    let st
    try {
        st = await fs.stat(realTarget)
    } catch (err) {
        if (isMissing(err)) return { ok: false, reason: 'missing' }
        throw err
    }
    if (!st.isFile) return { ok: false, reason: 'not_a_file' }

    return { ok: true, realPath: realTarget, realRoot }
}
