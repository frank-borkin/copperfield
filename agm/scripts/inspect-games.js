// Read-only inspection of config/games.json.
// Prints the shapes the AGM depends on and exits non-zero on any mismatch.
// Usage: node agm/scripts/inspect-games.js [path/to/games.json]
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const file = resolve(process.argv[2] || resolve(here, '../../config/games.json'))
const PILOT_NAME = 'An Hour to Kill'

const problems = []
const out = (line = '') => console.log(line)
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

let games
try {
    games = JSON.parse(readFileSync(file, 'utf8'))
} catch (err) {
    console.error(`Cannot read ${file}: ${err.message}`)
    process.exit(1)
}
if (!Array.isArray(games)) {
    console.error('games.json: expected a top-level array')
    process.exit(1)
}

// Expected shape of clues: { Category: string[] }
function checkClues(label, clues) {
    if (!isObj(clues)) {
        problems.push(`${label}.clues: expected object, got ${typeOf(clues)}`)
        return
    }
    for (const [cat, list] of Object.entries(clues)) {
        if (!Array.isArray(list)) {
            problems.push(`${label}.clues["${cat}"]: expected array, got ${typeOf(list)}`)
        } else {
            list.forEach((c, i) => {
                if (typeof c !== 'string') {
                    problems.push(`${label}.clues["${cat}"][${i}]: expected string, got ${typeOf(c)}`)
                }
            })
        }
    }
}

// Expected shape of audioclues: { Category: [{ "<mp3 path>": "<label>" }] }
function checkAudioClues(label, audio) {
    if (!isObj(audio)) {
        problems.push(`${label}.audioclues: expected object, got ${typeOf(audio)}`)
        return
    }
    for (const [cat, list] of Object.entries(audio)) {
        if (!Array.isArray(list)) {
            problems.push(`${label}.audioclues["${cat}"]: expected array, got ${typeOf(list)}`)
            continue
        }
        list.forEach((entry, i) => {
            const where = `${label}.audioclues["${cat}"][${i}]`
            if (!isObj(entry)) {
                problems.push(`${where}: expected object, got ${typeOf(entry)}`)
                return
            }
            const keys = Object.keys(entry)
            if (keys.length !== 1) {
                problems.push(`${where}: expected exactly 1 key (media path), got ${keys.length}`)
            }
            for (const k of keys) {
                if (typeof entry[k] !== 'string') {
                    problems.push(`${where}["${k}"]: expected string label, got ${typeOf(entry[k])}`)
                }
            }
        })
    }
}

// Expected shape of tickItems: { "<item name>": boolean }. index.js uses the keys as
// item names and the values as room-screen visibility.
function checkTickItems(label, tickItems) {
    if (!isObj(tickItems)) {
        problems.push(`${label}.tickItems: expected object, got ${typeOf(tickItems)}`)
        return
    }
    for (const [k, v] of Object.entries(tickItems)) {
        if (typeof v !== 'boolean') {
            problems.push(`${label}.tickItems["${k}"]: expected boolean, got ${typeOf(v)}`)
        }
    }
}

// Same flattening order as index.js: games in file order, each game's instances in order.
let flatIndex = 0
const flat = []

out(`File: ${file}`)
out(`Games: ${games.length}`)

games.forEach((g, gi) => {
    const label = `games[${gi}]`
    out()
    out(`=== ${label}: id=${g?.id} name=${JSON.stringify(g?.name)} ===`)
    if (!isObj(g)) {
        problems.push(`${label}: expected object, got ${typeOf(g)}`)
        return
    }
    out(`keys: ${Object.keys(g).join(', ')}`)

    if (typeof g.name !== 'string') problems.push(`${label}.name: expected string`)

    // clues
    if ('clues' in g) {
        out(`clues: ${typeOf(g.clues)}`)
        if (isObj(g.clues)) {
            for (const [cat, list] of Object.entries(g.clues)) {
                out(`  ${cat}: ${Array.isArray(list) ? list.length : typeOf(list)} clue(s)`)
            }
        }
        checkClues(label, g.clues)
    } else {
        out('clues: (absent)')
    }

    // audioclues
    if ('audioclues' in g) {
        out(`audioclues: ${typeOf(g.audioclues)}`)
        if (isObj(g.audioclues)) {
            for (const [cat, list] of Object.entries(g.audioclues)) {
                out(`  ${cat}: ${Array.isArray(list) ? list.length : typeOf(list)} audio clue(s)`)
            }
        }
        checkAudioClues(label, g.audioclues)
    } else {
        out('audioclues: (absent)')
    }

    // tickItems
    if ('tickItems' in g) {
        out(`tickItems: ${typeOf(g.tickItems)}`)
        if (isObj(g.tickItems)) {
            out(`  ${Object.keys(g.tickItems).length} item(s)`)
        }
        checkTickItems(label, g.tickItems)
    } else {
        out('tickItems: (absent)')
        problems.push(`${label}.tickItems: missing (index.js reads g.tickItems)`)
    }

    // timeline
    if ('timeline' in g) {
        const t = g.timeline
        out(
            `timeline: ${typeOf(t)}` +
                (Array.isArray(t) ? ` (${t.length} entries)` : isObj(t) ? ` (keys: ${Object.keys(t).join(', ')})` : '')
        )
    } else {
        out('timeline: (absent)')
    }

    // instances
    if (!Array.isArray(g.instances)) {
        problems.push(`${label}.instances: expected array, got ${typeOf(g.instances)}`)
        return
    }
    out(`instances: ${g.instances.length}`)
    g.instances.forEach((inst, ii) => {
        const il = `${label}.instances[${ii}]`
        if (!isObj(inst)) {
            problems.push(`${il}: expected object, got ${typeOf(inst)}`)
            return
        }
        if (!Number.isInteger(inst.id)) problems.push(`${il}.id: expected integer, got ${typeOf(inst.id)}`)
        if (typeof inst.gameLength !== 'number' || !(inst.gameLength > 0)) {
            problems.push(`${il}.gameLength: expected positive number, got ${JSON.stringify(inst.gameLength)}`)
        }
        flat.push({ index: flatIndex, id: inst.id, gameId: g.id, gameName: g.name, name: inst.name })
        out(
            `  array index ${flatIndex}: instance id=${inst.id} name=${JSON.stringify(inst.name)} ` +
                `gameLength=${inst.gameLength} agmEnabled=${JSON.stringify(inst.agmEnabled)}`
        )
        flatIndex++
    })
})

// Flattened index summary, same order as index.js
out()
out('=== Flattened instance array (index -> instance id, game id) ===')
for (const f of flat) {
    const note = f.index === f.id ? '' : '  <-- index differs from instance id'
    const gnote = f.index === f.gameId ? '' : '  <-- index differs from game id'
    out(`index ${f.index}: instance id ${f.id}, game id ${f.gameId} (${f.gameName})${note}${gnote}`)
}
const seen = new Set()
for (const f of flat) {
    if (seen.has(f.id)) problems.push(`duplicate instance id ${f.id}`)
    seen.add(f.id)
}

// Pilot game
out()
out(`=== Pilot game: ${PILOT_NAME} ===`)
const pilot = games.find((g) => isObj(g) && g.name === PILOT_NAME)
if (!pilot) {
    problems.push(`pilot game "${PILOT_NAME}" not found`)
    out('not found')
} else {
    const items = isObj(pilot.tickItems) ? Object.keys(pilot.tickItems) : []
    out(`tick items (${items.length}):`)
    items.forEach((k) => out(`  - ${k}`))
    const cats = isObj(pilot.clues) ? Object.keys(pilot.clues) : []
    out(`clue categories (${cats.length}): ${cats.join(', ')}`)
    const hasGeneral = cats.includes('General')
    out(`has General category: ${hasGeneral}`)
    if (!hasGeneral) problems.push(`pilot game "${PILOT_NAME}": no General clue category (needed for Requirement 7.4)`)
    const audioCount = isObj(pilot.audioclues)
        ? Object.values(pilot.audioclues).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0)
        : 0
    out(`has audioclues: ${audioCount > 0}${audioCount ? ` (${audioCount})` : ''}`)
    const pilotInstances = flat.filter((f) => f.gameId === pilot.id)
    out(`flattened index of its instances: ${pilotInstances.map((f) => `${f.index} (id ${f.id})`).join(', ')}`)
}

out()
if (problems.length) {
    out(`MISMATCHES (${problems.length}):`)
    problems.forEach((p) => out(`  - ${p}`))
    process.exit(1)
}
out('OK: all shapes match the expected design.')
