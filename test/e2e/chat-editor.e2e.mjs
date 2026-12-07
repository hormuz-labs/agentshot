// AgentShot's editor inside a chat, the way a person uses it: the real app's MCP server, its editor page hosted as
// Claude and ChatGPT host it (a sandboxed frame speaking MCP Apps, tool calls going through the chat), and a video like
// a phone's (1080×1920, 60 fps). Open the editor, watch the picture come, play it, leave it be (it must not reload or go
// black), split it, save it as a version (a render), export it. Each step is timed and printed; slow steps fail.
// Run: npx electron-vite build && node test/e2e/chat-editor.e2e.mjs
import { _electron as electron } from 'playwright-core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { dismissOnboarding } from './onboarding.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { bundledBinary } from './helpers.mjs'

const root = join(import.meta.dirname, '..', '..')
const tmp = mkdtempSync(join(tmpdir(), 'agentshot-chat-editor-'))
const home = join(tmp, 'home'); mkdirSync(home, { recursive: true })
// a phone's video: tall, 60 fps, with sound, 20 s
const video = join(tmp, 'phone-clip.mp4')
execFileSync(bundledBinary('ffmpeg'), ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=60:d=20', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=20',
  '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video])

/** How long each step took, for the table at the end; and the most each may take. */
const steps = []
async function step(name, limitMs, run) {
  const at = Date.now()
  try { return await run() } finally {
    const ms = Date.now() - at
    steps.push({ name, ms, limitMs })
    console.log(`${ms > limitMs ? '✗' : '✓'} ${name}: ${(ms / 1000).toFixed(1)} s${ms > limitMs ? ` (over ${limitMs / 1000} s)` : ''}`)
  }
}
const said = r => r.content.filter(b => b.type === 'text').map(b => b.text).join('\n')

const app = await electron.launch({ cwd: root, args: ['.', `--user-data-dir=${join(tmp, 'ud')}`, ...(process.platform === 'linux' ? ['--password-store=basic'] : [])],
  env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData'), XDG_CONFIG_HOME: '', CODEX_HOME: '', MANUL_PROJECTS: join(tmp, 'projects') } })
let chatServer, client
try {
  if (process.platform === 'linux') await app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true))
  const win = await app.firstWindow()
  await win.waitForSelector('text=What are we making?')
  await dismissOnboarding(win)
  const project = await step('bring the video in (a new project)', 60_000, () => win.evaluate(f => window.agentshot.project.create(f), video))

  // AgentShot's MCP server on, and a chat connected to it (as the Claude app is, through the launcher)
  await win.evaluate(() => window.agentshot.outside.set(true))
  const state = JSON.parse(readFileSync(join(tmp, 'ud', 'outside.json'), 'utf8'))
  client = new Client({ name: 'chat', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${state.port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${state.token}` } } }))
  const page = (await client.readResource({ uri: 'ui://agentshot/editor.html' })).contents[0].text

  // the chat: a page with the editor in a sandboxed frame; its tool calls go through here to AgentShot, as a chat's do
  const messages = []
  chatServer = createServer(async (req, res) => {
    if (req.url === '/page') return res.writeHead(200, { 'content-type': 'text/html' }).end(page)
    if (req.url === '/call') {
      let body = ''; for await (const c of req) body += c
      const { name, args } = JSON.parse(body)
      // the page keeps looking at the project: a call still on its way when the test ends is no failure of the test
      const r = await client.callTool({ name, arguments: args }).catch(e => ({ isError: true, content: [{ type: 'text', text: String(e.message) }] }))
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(r))
    }
    if (req.url === '/said') {
      let body = ''; for await (const c of req) body += c
      messages.push(JSON.parse(body)); return res.writeHead(200).end('{}')
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><meta charset=utf-8><title>Chat</title><body style="margin:0;background:#fff">
<iframe id=f sandbox="allow-scripts" allow="microphone" style="width:100%;height:760px;border:0"></iframe>
<script>
const f = document.getElementById('f'), send = m => f.contentWindow.postMessage(m, '*')
window.openEditor = r => send({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: r })
window.ready = new Promise(ok => { window.isReady = ok })
addEventListener('message', async e => { if (e.source !== f.contentWindow) return; const m = e.data
  if (m.method === 'ui/initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, hostInfo: { name: 'chat', version: '1' }, hostCapabilities: {}, hostContext: { theme: 'dark', displayMode: 'inline', availableDisplayModes: location.search.includes('fill') ? ['inline', 'fullscreen'] : ['inline'] } } })
  else if (m.method === 'ui/notifications/initialized') window.isReady()
  else if (m.method === 'tools/call') { const r = await fetch('/call', { method: 'POST', body: JSON.stringify({ name: m.params.name, args: m.params.arguments }) }).then(r => r.json()); send({ jsonrpc: '2.0', id: m.id, result: r }) }
  else if (m.method === 'ui/request-display-mode') { window.asked = m.params.mode; f.style.height = m.params.mode === 'fullscreen' ? '100vh' : '760px'; send({ jsonrpc: '2.0', id: m.id, result: { mode: m.params.mode } }); send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { displayMode: m.params.mode } }) }
  else if (m.method === 'ui/message' || m.method === 'ui/update-model-context') { await fetch('/said', { method: 'POST', body: JSON.stringify(m) }); send({ jsonrpc: '2.0', id: m.id, result: {} }) }
  // ?cap: sized as Claude.ai sizes a card in the conversation: to what the page asks, at most about 320 px
  else if (m.method === 'ui/notifications/size-changed') { window.sizes = [...(window.sizes || []), m.params.height]; if (location.search.includes('cap') && !window.asked) f.style.height = Math.min(m.params.height, 320) + 'px' }
  else if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} })
})
fetch('/page').then(r => r.text()).then(t => { f.srcdoc = t })
</script>`)
  })
  await new Promise(ok => chatServer.listen(0, '127.0.0.1', ok))
  const chatUrl = `http://127.0.0.1:${chatServer.address().port}/`
  // the chat in a window of its own
  const [chat] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(({ BrowserWindow }, url) => { const w = new BrowserWindow({ width: 1200, height: 800, show: true }); void w.loadURL(url) }, chatUrl),
  ])
  await chat.waitForFunction(() => window.ready)
  await chat.evaluate(() => window.ready)
  const editor = () => chat.frames().find(fr => fr !== chat.mainFrame())

  // 1. the model opens the editor: the tool's result goes to the page
  const opened = await step('open_editor answers', 10_000, () => client.callTool({ name: 'open_editor', arguments: {} }))
  assert.ok(!opened.isError, said(opened))
  await chat.evaluate(r => window.openEditor(r), opened)

  // 2. the picture: the editor's player has the video, ready to show a frame
  await step('the picture shows', 20_000, () => editor().waitForFunction(() => {
    const v = document.querySelector('[data-tour="picture"] video')
    return v && v.readyState >= 2
  }, null, { timeout: 60_000 }).catch(async e => {
    // what the player was doing, to know why
    console.log(await editor()?.evaluate(() => ({
      videos: [...document.querySelectorAll('video')].map(v => ({ src: v.getAttribute('src')?.slice(0, 120), ready: v.readyState, network: v.networkState, error: v.error && `${v.error.code} ${v.error.message}` })),
      text: document.body.innerText.slice(0, 300),
    })).catch(err => String(err)))
    throw e
  }))
  const through = await editor().evaluate(() => document.querySelector('[data-tour="picture"] video').src.startsWith('data:') ? 'through MCP (copies)' : 'from its address')
  console.log(`  video plays ${through}`)
  // from here on, count every time the player starts loading again (a reload: the picture goes black)
  await editor().evaluate(() => {
    window.reloads = 0
    for (const v of document.querySelectorAll('video')) v.addEventListener('loadstart', () => { window.reloads++ })
  })

  // 3. it plays
  await step('it plays (3 s of film advance)', 15_000, async () => {
    await editor().getByRole('button', { name: 'Play', exact: true }).click()
    await editor().waitForFunction(() => document.querySelector('[data-tour="picture"] video').currentTime > 3, null, { timeout: 60_000 })
    await editor().getByRole('button', { name: 'Pause', exact: true }).click()
  })

  // 4. left alone while the editor keeps looking at the project: no reloads, no black
  await new Promise(ok => setTimeout(ok, 8000))
  const reloads = await editor().evaluate(() => window.reloads)
  console.log(`${reloads ? '✗' : '✓'} left alone 8 s: ${reloads} reloads of the video`)
  assert.equal(reloads, 0, 'the video reloads (goes black) while nothing changes')

  // 5. a stretch of the timeline selected: the chat's model is told what it is (so "make this brighter" typed in the
  // chat's own box means it), and the editor says so
  await step('a selected range reaches the chat’s model', 10_000, async () => {
    const bar = await editor().getByTestId('timeline-scrubber').boundingBox()
    await chat.mouse.move(bar.x + bar.width * 0.2, bar.y + 30); await chat.mouse.down()
    await chat.mouse.move(bar.x + bar.width * 0.5, bar.y + 30, { steps: 8 })
    await chat.mouse.up()
    const told = () => messages.find(m => m.method === 'ui/update-model-context' && /Selected in it now: the part of the film from/.test(m.params.content?.[0]?.text))
    for (let i = 0; i < 100 && !told(); i++) await new Promise(ok => setTimeout(ok, 100))
    assert.ok(told(), 'the chat’s model was told the range')
    assert.match(told().params.content[0].text, /film time \d+\.\d\d–\d+\.\d\d s/)
    await editor().getByText(/knows what you selected/).waitFor()
    // let it go: the model hears that too
    await editor().getByRole('button', { name: 'Cancel' }).click()
    for (let i = 0; i < 50 && !messages.some(m => /Nothing is selected in it now/.test(m.params?.content?.[0]?.text || '')); i++) await new Promise(ok => setTimeout(ok, 100))
    assert.ok(messages.some(m => /Nothing is selected in it now/.test(m.params?.content?.[0]?.text || '')), 'the model heard the selection went')
  })

  // 5b. attaching a file from Files tells the chat's model too
  await step('attaching a file from Files reaches the chat’s model', 10_000, async () => {
    await editor().getByRole('button', { name: 'Files' }).click()
    await editor().getByRole('button', { name: 'Attach' }).first().click()
    for (let i = 0; i < 50 && !messages.some(m => /Files attached from the Files panel.*phone-clip\.mp4/.test(m.params?.content?.[0]?.text || '')); i++) await new Promise(ok => setTimeout(ok, 100))
    assert.ok(messages.some(m => /Files attached from the Files panel.*phone-clip\.mp4/.test(m.params?.content?.[0]?.text || '')), 'the model heard the attached file')
    await editor().getByRole('button', { name: 'Attached' }).first().click()
    await editor().getByRole('button', { name: 'Close files' }).click()
  })

  // 6. a note at the playhead: a box to type in opens there, and what is typed goes to the chat as the user's message,
  // saying where in the film it points
  await step('a note goes to the chat', 10_000, async () => {
    await editor().getByRole('button', { name: 'Note', exact: true }).click()
    const ask = editor().getByRole('textbox', { name: 'What should change here?' })
    await ask.fill('make this part brighter')
    await ask.press('Enter')
    for (let i = 0; i < 100 && !messages.some(m => m.method === 'ui/message'); i++) await new Promise(ok => setTimeout(ok, 100))
  })
  const note = messages.find(m => m.method === 'ui/message')
  assert.ok(note, 'the note reached the chat')
  assert.match(note.params.content[0].text, /^At \d+:\d\d\.\d: make this part brighter/)
  assert.match(note.params.content[0].text, /film time \d/)

  // 7. split at the playhead, from the editor's own button: the film is two pieces
  await step('split', 10_000, async () => {
    await editor().getByRole('button', { name: 'Split', exact: true }).click()
    await editor().getByRole('button', { name: 'Save as version' }).waitFor({ timeout: 30_000 })
  })
  const afterSplit = JSON.parse(said(await client.callTool({ name: 'project_state', arguments: {} })))
  assert.equal(afterSplit.timeline.pieces.length, 2, 'the film is in two pieces after Split')
  assert.ok(messages.some(m => m.method === 'ui/update-model-context' && /Last done in it: changed the edit by hand/.test(JSON.stringify(m))), 'the chat’s model heard of the edit')

  // 8. save it as a version: a render; it becomes the version on screen
  const versions = afterSplit.versions.length
  await step('save as version (render)', 120_000, async () => {
    await editor().getByRole('button', { name: 'Save as version' }).click()
    for (;;) {
      const now = JSON.parse(said(await client.callTool({ name: 'project_state', arguments: {} })))
      if (now.versions.length > versions) break
      await new Promise(ok => setTimeout(ok, 1000))
    }
  })

  // 8b. a zoom (as Claude sets one, set_video_framing): the picture is drawn twice the frame's size and the frame shows
  // the middle of it, not a thin strip (a <video> is no wider than its box unless told, and was squeezed)
  await step('a zoom shows as a zoom', 15_000, async () => {
    const tl = JSON.parse(said(await client.callTool({ name: 'project_state', arguments: {} }))).timeline
    // every piece, so the one on screen is zoomed wherever the playhead is
    const ids = tl.pieces.map(line => line.split(' ')[0])
    const set = await client.callTool({ name: 'set_video_framing', arguments: { ids, framing: { fit: 'contain', zoom: 2, x: 0, y: 0 } } })
    assert.ok(!set.isError, said(set))
    await editor().locator('[data-film-tools]').isVisible() // the panel is the whole editor here
    await editor().getByRole('button', { name: 'Play', exact: true }).click()
    await editor().getByRole('button', { name: 'Pause', exact: true }).click()
    const drawn = await editor().waitForFunction(() => {
      const view = document.querySelector('[data-video-viewport]')?.getBoundingClientRect()
      const v = [...document.querySelectorAll('[data-edit-player]')].find(el => getComputedStyle(el).visibility !== 'hidden')?.getBoundingClientRect()
      return view && v && view.width > 0 && v.width / view.width > 1.5 ? { ratio: v.width / view.width, left: v.left - view.left, viewW: view.width } : false
    }, null, { timeout: 10_000 }).then(h => h.jsonValue()).catch(async e => {
      console.log(await editor().evaluate(() => ({
        view: document.querySelector('[data-video-viewport]')?.getBoundingClientRect().toJSON(),
        players: [...document.querySelectorAll('[data-edit-player]')].map(el => ({ rect: el.getBoundingClientRect().toJSON(), style: el.getAttribute('style'), vis: getComputedStyle(el).visibility, maxW: getComputedStyle(el).maxWidth, src: el.getAttribute('src')?.slice(-30) })),
        main: !!document.querySelector('[data-tour="picture"] video:not([data-edit-player])'),
      })))
      throw e
    })
    assert.ok(Math.abs(drawn.ratio - 2) < 0.05, `the picture is ${drawn.ratio.toFixed(2)}× the frame, not 2×`)
    assert.ok(Math.abs(drawn.left + drawn.viewW / 2) < 4, 'centred: half a frame off to the left')
  })

  // 8c. what the editor previews is what a render makes: the zoomed frame at 0:02 in the editor (drawn live in the
  // browser) and the same frame of the rendered file (made by ffmpeg) match, pixel for pixel near enough; the frame
  // without the zoom doesn't, so the comparison can tell
  await step('the preview matches the render', 120_000, async () => {
    // off centre too, so where the picture sits is compared, not only how big it is
    const ids = JSON.parse(said(await client.callTool({ name: 'project_state', arguments: {} }))).timeline.pieces.map(line => line.split(' ')[0])
    await client.callTool({ name: 'set_video_framing', arguments: { ids, framing: { fit: 'contain', zoom: 2, x: 0.15, y: -0.1 } } })
    await editor().waitForFunction(() => {
      const view = document.querySelector('[data-video-viewport]')?.getBoundingClientRect()
      const v = [...document.querySelectorAll('[data-edit-player]')].find(el => getComputedStyle(el).visibility !== 'hidden')?.getBoundingClientRect()
      return view && v && Math.abs((v.left - view.left) - (-0.5 + 0.15) * view.width) < 3
    }, null, { timeout: 15_000 })
    const go = editor().getByRole('textbox', { name: 'Go to time' })
    await go.fill('0:02'); await go.press('Enter')
    await editor().waitForFunction(() => {
      const v = [...document.querySelectorAll('[data-edit-player]')].find(el => getComputedStyle(el).visibility !== 'hidden')
      return v && Math.abs(v.currentTime - 2) < 0.05 && !v.seeking && v.readyState >= 2
    }, null, { timeout: 15_000 })
    await new Promise(ok => setTimeout(ok, 500))
    const shown = join(tmp, 'preview.png')
    await editor().locator('[data-video-viewport]').screenshot({ path: shown })
    // the app's own render of this edit
    const made = await client.callTool({ name: 'rerender_timeline', arguments: { title: 'Zoomed, to compare' } })
    assert.ok(!made.isError, said(made))
    const st = JSON.parse(said(await client.callTool({ name: 'project_state', arguments: {} })))
    const rendered = st.versions.find(v => v.id === st.proposal)?.path
    assert.ok(rendered, 'the render is proposed')
    // both as the same small grey picture, compared by their pattern (correlation, 1 = the same): the browser and ffmpeg
    // turn video colours into pixels a little differently (a shade darker), which says nothing of what is shown where;
    // a different zoom, place or crop changes the pattern
    const grey = (input, at) => execFileSync(bundledBinary('ffmpeg'), ['-v', 'error', ...(at != null ? ['-ss', String(at)] : []), '-i', input, '-frames:v', '1',
      '-vf', 'scale=90:160:flags=area,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 20 })
    const alike = (a, b) => {
      const n = a.length, ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n
      let ab = 0, aa = 0, bb = 0
      for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y }
      return ab / Math.sqrt(aa * bb)
    }
    const preview = grey(shown), render = grey(join(project.dir, rendered), 2), unzoomed = grey(video, 2)
    const same = alike(preview, render), apart = alike(preview, unzoomed)
    if (process.env.KEEP_FRAMES) {
      execFileSync(bundledBinary('ffmpeg'), ['-y', '-v', 'error', '-i', shown, '-vf', 'scale=360:640', join(process.env.KEEP_FRAMES, 'preview.png')])
      execFileSync(bundledBinary('ffmpeg'), ['-y', '-v', 'error', '-ss', '2', '-i', join(project.dir, rendered), '-frames:v', '1', '-vf', 'scale=360:640', join(process.env.KEEP_FRAMES, 'render.png')])
    }
    console.log(`  preview vs render: ${same.toFixed(3)} alike (1 = the same); preview vs the frame unzoomed: ${apart.toFixed(3)}`)
    assert.ok(same > 0.95, `the editor shows something else than the render makes (${same.toFixed(3)} alike)`)
    assert.ok(apart < same - 0.1, 'the comparison can tell a zoomed frame from an unzoomed one')
    // back to the version as it was, for the steps after
    await client.callTool({ name: 'decide_version', arguments: { accept: false } })
  })

  // 9. export it, as the chat's model would
  const exported = await step('export', 120_000, async () => {
    // asked as the chat asks it, raw, to see what comes back when it fails
    const r = await fetch(`http://127.0.0.1:${state.port}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${state.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'export_video', arguments: { preset: 'original', captions: 'none' } } }) })
    const text = await r.text()
    if (r.status !== 200) throw new Error(`export: ${r.status} ${text.slice(0, 300)}`)
    return JSON.parse(text).result
  })
  assert.ok(!exported.isError, said(exported))
  const file = /Exported (\S+?)(?: and|\.$)/.exec(said(exported))?.[1]
  assert.ok(file && existsSync(isAbsolute(file) ? file : join(project.dir, file)), `the export is on disk: ${said(exported)}`)

  // 10. in a chat that can show it beside the conversation (Claude.ai): a card in the conversation (the picture, play,
  // and the way to the editor), and the whole editor once the user asks for it there
  await step('a card in the chat, the editor beside it', 20_000, async () => {
    const fresh = await client.callTool({ name: 'open_editor', arguments: {} })
    // just opened: the editor asks to go beside the chat by itself
    await chat.goto(`${chatUrl}?fill`)
    await chat.waitForFunction(() => window.ready); await chat.evaluate(() => window.ready)
    await chat.evaluate(r => window.openEditor(r), fresh)
    await chat.waitForFunction(() => window.asked === 'fullscreen')
    // where the chat doesn't do that unasked by the user (Claude.ai), or draws the card again later: a card, and a button
    await chat.goto(`${chatUrl}?fill&cap`)
    await chat.waitForFunction(() => window.ready); await chat.evaluate(() => window.ready)
    await chat.evaluate(r => window.openEditor(r), { ...fresh, structuredContent: { ...fresh.structuredContent, openedAt: undefined } })
    const beside = editor().getByRole('button', { name: 'Edit beside the chat' })
    await beside.waitFor()
    assert.equal(await editor().locator('[data-film-tools]').isVisible(), false, 'no timeline in the card')
    // taller than a strip: the card asks the chat for 480 px, and fits the frame it is given (its bar in sight)
    await chat.waitForFunction(() => window.sizes?.includes(480))
    await chat.waitForFunction(() => document.getElementById('f').getBoundingClientRect().height <= 321)
    await editor().waitForFunction(() => { const c = document.querySelector('[data-compact]'); return !!c && c.getBoundingClientRect().bottom <= window.innerHeight + 1 })
    assert.ok(await beside.isVisible(), 'the card’s bar, and its button, in sight in a 320 px frame')
    await beside.click()
    await chat.waitForFunction(() => window.asked === 'fullscreen')
    await editor().locator('[data-film-tools]').waitFor({ state: 'visible' })
    await editor().getByRole('button', { name: 'Split', exact: true }).waitFor()
  })

  // 11. switching projects in the editor: the project's name opens the person's projects; another is one click away,
  // and the chat's model hears of it. On a computer a new project is made in the app, so none is offered here.
  await step('switch to another project', 20_000, () => switchProject().catch(async e => {
    console.log('  editor shows:', JSON.stringify(await editor().evaluate(() => ({ button: document.querySelector('[data-projects-button]')?.textContent, panel: !!document.querySelector('[data-projects-panel]'), projects: [...document.querySelectorAll('[data-project]')].map(x => x.getAttribute('data-project')), text: document.querySelector('[data-projects-panel]')?.textContent?.slice(0, 200) })).catch(err => String(err))))
    throw e
  }))
  async function switchProject() {
    const other = join(tmp, 'second-clip.mp4')
    execFileSync(bundledBinary('ffmpeg'), ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', other])
    const second = await win.evaluate(f => window.agentshot.project.create(f), other)
    await editor().locator('[data-projects-button]').click()
    const panel = editor().getByRole('dialog', { name: 'Your projects' })
    await panel.locator(`[data-project="${second.dir.split(/[\\/]/).pop()}"]`).waitFor()
    assert.equal(await panel.locator('[data-project]').count(), 2, 'both projects listed')
    assert.equal(await panel.getByRole('button', { name: 'New project' }).count(), 0, 'no new project on a computer')
    await panel.locator(`[data-project="${second.dir.split(/[\\/]/).pop()}"]`).click()
    await editor().locator('[data-projects-button]', { hasText: second.title }).waitFor()
    const folder = second.dir.split(/[\\/]/).pop()
    assert.ok(messages.some(m => m.method === 'ui/update-model-context' && (m.params?.content?.[0]?.text || '').includes(`switched AgentShot's editor to project "${folder}"`)), 'the model heard of the switch')
  }

  // 12. what the user hit: a card switched to another project came back on the old one once the chat drew it again
  // (it hands the page the result it opened with), and calls naming no project went on using the old one
  await step('a switch holds: card drawn again, calls naming none', 30_000, async () => {
    const shot = await client.callTool({ name: 'open_editor', arguments: {} })
    const first = (await client.callTool({ name: 'editor_projects', arguments: {} })).structuredContent.projects
    const [newest, older] = first // newest first
    // a card from the history (opened ten minutes ago), on the newest project
    const old = { ...shot, structuredContent: { ...shot.structuredContent, openedAt: Date.now() - 10 * 60_000 } }
    const draw = async () => {
      await chat.goto(`${chatUrl}?fill`)
      await chat.waitForFunction(() => window.ready); await chat.evaluate(() => window.ready)
      await chat.evaluate(r => window.openEditor(r), old)
    }
    await draw()
    await editor().locator('[data-projects-button]', { hasText: newest.title }).waitFor()
    // switch to the older one
    await editor().locator('[data-projects-button]').click()
    await editor().getByRole('dialog', { name: 'Your projects' }).locator(`[data-project="${older.folder}"]`).click()
    await editor().locator('[data-projects-button]', { hasText: older.title }).waitFor()
    // the model, naming no project, is now about it
    const listed = (await client.callTool({ name: 'projects', arguments: {} })).content[0].text
    assert.match(listed, new RegExp(`${older.folder}:.*\\(used when no project is given\\)`), `the switched-to project is the one used: ${listed}`)
    // the chat draws the card again with the result it opened with: still the one switched to
    await draw()
    await editor().locator('[data-projects-button]', { hasText: older.title }).waitFor()
    await chat.waitForTimeout(3000) // a few looks again: it stays there
    assert.equal(await editor().locator('[data-projects-button]').textContent(), older.title, 'stays on the project switched to')
  })

  console.log('\nstep                                 time    limit')
  for (const s of steps) console.log(`${s.name.padEnd(36)} ${(s.ms / 1000).toFixed(1).padStart(5)} s ${(s.limitMs / 1000).toFixed(0).padStart(5)} s`)
  const slow = steps.filter(s => s.ms > s.limitMs)
  assert.equal(slow.length, 0, `too slow: ${slow.map(s => s.name).join(', ')}`)
  console.log('\nchat editor e2e: ok')
} finally {
  await client?.close().catch(() => {})
  chatServer?.close()
  await app.close()
}
