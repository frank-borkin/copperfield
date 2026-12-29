// The only file system access in agm/src/ingest/. It exposes read operations only:
// realpath, stat, readdir and openRead. No write, rename, truncate, unlink or
// open-for-write function exists here (Requirements 23.1, 25.1, 25.2, 15.10).
import fsp from 'node:fs/promises'

function toStat(st, isSymbolicLink) {
    return {
        isFile: st.isFile(),
        isSymbolicLink,
        size: st.size,
        dev: st.dev,
        ino: st.ino,
        mtimeMs: st.mtimeMs,
        birthtimeMs: st.birthtimeMs,
    }
}

async function realpath(p) {
    return fsp.realpath(p)
}

async function stat(p) {
    const link = await fsp.lstat(p)
    if (link.isSymbolicLink()) {
        // Describe the target, but flag the link.
        return toStat(await fsp.stat(p), true)
    }
    return toStat(link, false)
}

async function readdir(dir) {
    return fsp.readdir(dir)
}

async function openRead(p) {
    const handle = await fsp.open(p, 'r')
    return {
        async fstat() {
            return toStat(await handle.stat(), false)
        },
        async read(buf, position, length) {
            const { bytesRead } = await handle.read(buf, 0, length, position)
            return bytesRead
        },
        async close() {
            await handle.close()
        },
    }
}

export const readOnlyFs = Object.freeze({ realpath, stat, readdir, openRead })
export { realpath, stat, readdir, openRead }
