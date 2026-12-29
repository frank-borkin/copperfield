'use strict'
/* AGM Calibration_Tool page. Vanilla JavaScript, no build step. All text is written with
   textContent, never innerHTML. The session cookie is HttpOnly; the CSRF token is kept in memory
   and sent as X-CSRF-Token on every state-changing request. */
;(function () {
    const $ = (id) => document.getElementById(id)
    const canvas = $('canvas')
    const ctx = canvas.getContext('2d')

    const st = {
        csrf: null,
        instance: 0,
        snapshotId: null,
        img: null,
        tickItems: [],
        version: null,
        cal: { regions: [], driftReference: null, frame: null, previousVersion: null },
        selected: -1,
        tool: 'rect', // rect | poly | drift
        drag: null, // { x0, y0, x1, y1 } while dragging a rectangle
        points: [], // polygon vertices being drawn
        hover: null,
        counter: 0,
    }

    function say(text) {
        $('status').textContent = text || ''
    }

    function showIssues(issues) {
        const box = $('issues')
        box.textContent = ''
        for (const i of issues || []) {
            const line = document.createElement('div')
            const where = i.region ? `Region "${i.region}"` : 'Calibration'
            line.textContent = `${where}: ${i.message || i.code || 'invalid'}`
            box.appendChild(line)
        }
    }

    async function api(method, path, body) {
        const headers = {}
        if (body !== undefined) headers['content-type'] = 'application/json'
        if (method !== 'GET') headers['x-csrf-token'] = st.csrf || ''
        const res = await fetch(path, {
            method,
            headers,
            credentials: 'same-origin',
            body: body === undefined ? undefined : JSON.stringify(body),
        })
        if (res.status === 401 && path !== '/api/login') {
            showLogin('Session expired. Log in again.')
        }
        let data = null
        const type = res.headers.get('content-type') || ''
        if (type.startsWith('application/json')) data = await res.json().catch(() => null)
        return { status: res.status, ok: res.ok, data }
    }

    // ---- login ----
    function showLogin(message) {
        st.csrf = null
        $('login-view').classList.remove('hidden')
        $('tool-view').classList.add('hidden')
        $('logout').classList.add('hidden')
        $('who').textContent = ''
        $('login-error').textContent = message || ''
    }

    $('login-form').addEventListener('submit', async (e) => {
        e.preventDefault()
        $('login-error').textContent = ''
        const r = await api('POST', '/api/login', { name: $('login-name').value, token: $('login-token').value })
        $('login-token').value = ''
        if (!r.ok) {
            $('login-error').textContent = r.status === 429 ? 'Too many attempts. Wait a minute.' : 'Login failed.'
            return
        }
        st.csrf = r.data.csrfToken
        $('who').textContent = `Operator: ${r.data.operator}`
        $('login-view').classList.add('hidden')
        $('tool-view').classList.remove('hidden')
        $('logout').classList.remove('hidden')
        await loadCalibration()
    })

    $('logout').addEventListener('click', async () => {
        await api('POST', '/api/logout', {})
        showLogin('')
    })

    // ---- load and snapshot ----
    function readInstance() {
        const n = Number($('instance').value)
        st.instance = Number.isInteger(n) && n >= 0 ? n : 0
        return st.instance
    }

    async function loadCalibration() {
        readInstance()
        say('Loading...')
        const r = await api('GET', `/api/calibration/${st.instance}`)
        if (!r.ok) return say(r.status === 404 ? 'Unknown instance.' : 'Could not load calibration.')
        st.tickItems = Array.isArray(r.data.tickItems)
            ? r.data.tickItems.map(String)
            : Object.keys(r.data.tickItems || {})
        st.version = r.data.version
        const c = r.data.calibration
        st.cal = c
            ? {
                  regions: c.regions || [],
                  driftReference: c.driftReference || null,
                  frame: c.frame || null,
                  previousVersion: c.version || null,
              }
            : { regions: [], driftReference: null, frame: null, previousVersion: null }
        st.selected = -1
        st.counter = st.cal.regions.length
        $('version').textContent = `${r.data.game} / ${r.data.camera} / ${st.version || 'no saved version'}`
        showIssues([])
        say(c ? 'Loaded saved calibration. Take a snapshot to edit or capture references.' : 'No calibration yet. Take a snapshot.')
        refreshAll()
    }

    $('load').addEventListener('click', loadCalibration)

    $('snap').addEventListener('click', async () => {
        readInstance()
        say('Capturing snapshot...')
        const r = await api('POST', '/api/snapshot', { instance: st.instance })
        if (!r.ok) return say(r.status === 404 ? 'Unknown instance.' : 'Snapshot failed.')
        const img = new Image()
        img.onload = () => {
            st.img = img
            st.snapshotId = r.data.id
            const scale = Math.min(1, 960 / img.naturalWidth)
            canvas.width = Math.round(img.naturalWidth * scale)
            canvas.height = Math.round(img.naturalHeight * scale)
            st.cal.frame = { width: img.naturalWidth, height: img.naturalHeight }
            say('Snapshot ready. Snapshots expire after 10 minutes.')
            draw()
        }
        img.onerror = () => say('Could not load the snapshot image.')
        img.src = `/api/snapshot/${r.data.id}.jpg`
    })

    // ---- drawing ----
    function setTool(tool) {
        st.tool = tool
        st.drag = null
        st.points = []
        for (const [id, t] of [['tool-rect', 'rect'], ['tool-poly', 'poly'], ['tool-drift', 'drift']]) {
            $(id).classList.toggle('active', t === tool)
        }
        draw()
    }
    $('tool-rect').addEventListener('click', () => setTool('rect'))
    $('tool-poly').addEventListener('click', () => setTool('poly'))
    $('tool-drift').addEventListener('click', () => setTool('drift'))
    $('undo-draw').addEventListener('click', () => setTool(st.tool))
    $('poly-finish').addEventListener('click', finishPolygon)

    const clamp = (v) => Math.min(1, Math.max(0, v))
    function pos(e) {
        const b = canvas.getBoundingClientRect()
        return { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) }
    }

    canvas.addEventListener('mousedown', (e) => {
        if (!st.img) return say('Take a snapshot first.')
        const p = pos(e)
        if (st.tool === 'poly') {
            st.points.push([p.x, p.y])
            draw()
        } else {
            st.drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y }
        }
    })
    canvas.addEventListener('mousemove', (e) => {
        const p = pos(e)
        if (st.drag) {
            st.drag.x1 = p.x
            st.drag.y1 = p.y
            draw()
        } else if (st.tool === 'poly' && st.points.length) {
            st.hover = p
            draw()
        }
    })
    canvas.addEventListener('mouseup', () => {
        const d = st.drag
        if (!d) return
        st.drag = null
        const rect = { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) }
        if (rect.w === 0 || rect.h === 0) return draw()
        if (st.tool === 'drift') {
            st.cal.driftReference = { rect }
            refreshAll()
            say('Drift area marked. Capture its reference image.')
        } else addRegion({ rect })
    })
    canvas.addEventListener('dblclick', () => {
        // The two clicks of a double click each added a vertex at the same spot. Drop the duplicate.
        if (st.tool === 'poly') {
            st.points.pop()
            finishPolygon()
        }
    })

    function finishPolygon() {
        if (st.tool !== 'poly') return
        if (st.points.length < 3) return say('A polygon needs at least three vertices.')
        const polygon = st.points
        st.points = []
        addRegion({ polygon })
    }

    function addRegion(geometry) {
        st.counter += 1
        let id = `r${st.counter}`
        while (st.cal.regions.some((r) => r.id === id)) id = `r${++st.counter}`
        st.cal.regions.push({ id, name: `Region ${st.counter}`, ...geometry, states: [] })
        st.selected = st.cal.regions.length - 1
        say('Region added. Name it, map it to a Tick_Item and add states.')
        refreshAll()
    }

    function outline(points, color, fill) {
        if (!points.length) return
        ctx.beginPath()
        points.forEach(([x, y], i) => (i ? ctx.lineTo(x * canvas.width, y * canvas.height) : ctx.moveTo(x * canvas.width, y * canvas.height)))
        ctx.closePath()
        if (fill) {
            ctx.fillStyle = fill
            ctx.fill()
        }
        ctx.strokeStyle = color
        ctx.lineWidth = 2
        ctx.stroke()
    }
    const rectPoints = (r) => [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]
    const pointsOf = (region) => (region.rect ? rectPoints(region.rect) : region.polygon || [])

    function draw() {
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        if (st.img) ctx.drawImage(st.img, 0, 0, canvas.width, canvas.height)
        else {
            ctx.fillStyle = '#888'
            ctx.fillText('No snapshot yet', 20, 30)
        }
        st.cal.regions.forEach((r, i) => {
            const sel = i === st.selected
            outline(pointsOf(r), sel ? '#4da3ff' : '#ffd24d', sel ? 'rgba(77,163,255,0.25)' : 'rgba(255,210,77,0.12)')
            const p = pointsOf(r)[0]
            if (p) {
                ctx.fillStyle = '#fff'
                ctx.fillText(r.name || r.id, p[0] * canvas.width + 4, p[1] * canvas.height + 14)
            }
        })
        const d = st.cal.driftReference
        if (d && d.rect) outline(rectPoints(d.rect), '#ff6bd6', 'rgba(255,107,214,0.12)')
        if (st.drag) {
            const g = st.drag
            outline(rectPoints({ x: Math.min(g.x0, g.x1), y: Math.min(g.y0, g.y1), w: Math.abs(g.x1 - g.x0), h: Math.abs(g.y1 - g.y0) }), '#fff')
        }
        if (st.points.length) {
            const pts = st.hover ? [...st.points, [st.hover.x, st.hover.y]] : st.points
            ctx.beginPath()
            pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * canvas.width, y * canvas.height) : ctx.moveTo(x * canvas.width, y * canvas.height)))
            ctx.strokeStyle = '#fff'
            ctx.lineWidth = 2
            ctx.stroke()
        }
    }

    // ---- region list and editor ----
    function option(select, value, label, selected) {
        const o = document.createElement('option')
        o.value = value
        o.textContent = label
        o.selected = selected
        select.appendChild(o)
    }

    function refreshAll() {
        const list = $('regions')
        list.textContent = ''
        st.cal.regions.forEach((r, i) => {
            const li = document.createElement('li')
            if (i === st.selected) li.className = 'sel'
            const span = document.createElement('span')
            span.textContent = `${r.name || r.id}${r.tickItem ? ` \u2192 ${r.tickItem}` : ''}`
            span.style.cursor = 'pointer'
            span.addEventListener('click', () => {
                st.selected = i
                refreshAll()
            })
            li.appendChild(span)
            list.appendChild(li)
        })
        const r = st.cal.regions[st.selected]
        $('editor').classList.toggle('hidden', !r)
        if (r) {
            $('r-name').value = r.name || ''
            const tick = $('r-tick')
            tick.textContent = ''
            option(tick, '', '(none)', !r.tickItem)
            const ids = st.tickItems.includes(r.tickItem) || !r.tickItem ? st.tickItems : [...st.tickItems, r.tickItem]
            for (const id of ids) option(tick, id, id, id === r.tickItem)
            const init = $('r-initial')
            init.textContent = ''
            option(init, '', '(none)', !r.initialState)
            for (const s of r.states || []) option(init, s.name, s.name, s.name === r.initialState)
            const states = $('states')
            states.textContent = ''
            for (const s of r.states || []) {
                const li = document.createElement('li')
                li.appendChild(document.createTextNode(`${s.name} ${s.reference ? '[reference captured]' : '[no reference]'} `))
                const cap = document.createElement('button')
                cap.textContent = 'Capture reference'
                cap.addEventListener('click', () => captureStateReference(r, s))
                const del = document.createElement('button')
                del.textContent = 'Remove'
                del.addEventListener('click', () => {
                    r.states = r.states.filter((x) => x !== s)
                    if (r.initialState === s.name) delete r.initialState
                    refreshAll()
                })
                li.append(cap, del)
                states.appendChild(li)
            }
        }
        const d = st.cal.driftReference
        $('drift-info').textContent = d && d.rect ? `Area set${d.image ? ', reference captured' : ', no reference yet'}` : 'Not set'
        draw()
    }

    $('r-name').addEventListener('input', (e) => {
        const r = st.cal.regions[st.selected]
        if (!r) return
        r.name = e.target.value
        // Keep the list and canvas label in step without rebuilding the input (keeps focus).
        const li = $('regions').children[st.selected]
        if (li) li.firstChild.textContent = `${r.name || r.id}${r.tickItem ? ` \u2192 ${r.tickItem}` : ''}`
        draw()
    })
    $('r-tick').addEventListener('change', (e) => {
        const r = st.cal.regions[st.selected]
        if (!r) return
        if (e.target.value) r.tickItem = e.target.value
        else delete r.tickItem
        refreshAll()
    })
    $('r-initial').addEventListener('change', (e) => {
        const r = st.cal.regions[st.selected]
        if (!r) return
        if (e.target.value) r.initialState = e.target.value
        else delete r.initialState
    })
    $('s-add').addEventListener('click', () => {
        const r = st.cal.regions[st.selected]
        const name = $('s-new').value.trim()
        if (!r || !name) return
        r.states = r.states || []
        if (r.states.some((s) => s.name === name)) return say('That state already exists.')
        r.states.push({ name })
        $('s-new').value = ''
        refreshAll()
    })
    $('r-delete').addEventListener('click', () => {
        if (st.selected < 0) return
        st.cal.regions.splice(st.selected, 1)
        st.selected = -1
        refreshAll()
    })

    // ---- reference capture ----
    async function captureReference(regionId, state, geometry) {
        if (!st.snapshotId) {
            say('Take a snapshot first.')
            return null
        }
        const body = { snapshotId: st.snapshotId, regionId, state, region: geometry }
        let r = await api('POST', '/api/reference', body)
        if (r.status === 409 && r.data && r.data.error === 'ack_required') {
            if (!window.confirm(r.data.message || 'Confirm that no people are in view.')) return null
            r = await api('POST', '/api/reference', { ...body, noPeopleAck: true })
        }
        if (!r.ok) {
            const msg = r.data && (r.data.message || r.data.error)
            say(`Reference capture failed${msg ? `: ${msg}` : ''}`)
            return null
        }
        say(`Reference captured${r.data.acknowledgedNoPeople ? ' (no-people confirmed by operator)' : ''}.`)
        return { image: r.data.image, sha256: r.data.sha256 }
    }

    async function captureStateReference(region, state) {
        const geometry = region.rect ? { rect: region.rect } : { polygon: region.polygon }
        const ref = await captureReference(region.id, state.name, geometry)
        if (ref) {
            state.reference = ref
            refreshAll()
        }
    }

    $('drift-capture').addEventListener('click', async () => {
        const d = st.cal.driftReference
        if (!d || !d.rect) return say('Mark the drift area first.')
        const ref = await captureReference('drift', 'reference', { rect: d.rect })
        if (ref) {
            st.cal.driftReference = { rect: d.rect, image: ref.image, sha256: ref.sha256 }
            refreshAll()
        }
    })
    $('drift-clear').addEventListener('click', () => {
        st.cal.driftReference = null
        refreshAll()
    })
    $('drift-override').addEventListener('click', async () => {
        const r = await api('POST', '/api/drift/override', { instance: readInstance() })
        say(r.ok ? 'Drift alert overridden.' : 'Drift override failed.')
    })

    // ---- validate and save ----
    function buildCalibration() {
        const cal = {
            schema: 1,
            frame: st.cal.frame,
            previousVersion: st.cal.previousVersion || null,
            regions: st.cal.regions.map((r) => {
                const out = { id: r.id, name: r.name, states: (r.states || []).map((s) => ({ ...s })) }
                if (r.rect) out.rect = r.rect
                else out.polygon = r.polygon
                if (r.tickItem) out.tickItem = r.tickItem
                if (r.initialState) out.initialState = r.initialState
                return out
            }),
        }
        if (st.cal.driftReference) cal.driftReference = st.cal.driftReference
        return cal
    }

    async function submit(path, okText) {
        showIssues([])
        if (!st.cal.frame) return say('Take a snapshot first so the frame size is known.')
        const r = await api('POST', path, { instance: readInstance(), calibration: buildCalibration() })
        if (r.status === 422 || (r.ok && r.data && r.data.ok === false)) {
            say('Nothing saved. Fix the issues below.')
            return showIssues(r.data && r.data.issues)
        }
        if (!r.ok) return say(`Request failed (${r.status}).`)
        say(okText(r.data))
        if (path === '/api/calibration') {
            st.version = r.data.version
            $('version').textContent = `saved as ${r.data.version}`
            st.cal.previousVersion = r.data.version
        }
    }

    $('validate').addEventListener('click', () => submit('/api/calibration/validate', () => 'Calibration is valid.'))
    $('save').addEventListener('click', () => submit('/api/calibration', (d) => `Saved ${d.version}.`))

    showLogin('')
    draw()
})()
