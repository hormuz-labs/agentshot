import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { callTool, OutsideAccess, pickProject, toolList, type Editor } from '../src/main/mcp'
import { APP_MIME, EDITOR_URI } from '../src/shared/editor-view'
import { startAgent } from '../src/main/agent'
import { ClaudeCodeConnection } from '../src/main/claude-code'
import { Memory } from '../src/main/memory'
import { Skills } from '../src/main/skills'

vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), execFile: vi.fn() }))

type Any = Record<string, any>
const A = { dir: '/films/holiday', title: 'Holiday' }, B = { dir: '/films/launch-2', title: 'Launch' }
const never = new AbortController().signal

function editor(over: Partial<Editor> = {}): Editor {
  return {
    tools: () => [{ name: 'seek', description: 'Move the playhead.', parameters: { type: 'object', properties: { t: { type: 'number' } }, required: ['t'] } }],
    call: vi.fn(async (dir, name, args) => ({ content: [{ type: 'text' as const, text: `${name} ${JSON.stringify(args)} in ${dir}` }] })),
    projects: () => [A, B],
    addFiles: vi.fn(async () => ['media/song.mp3 (music)']),
    ...over,
  }
}

const servers: OutsideAccess[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(s => s.stop())); vi.mocked(execFile).mockReset() })
/** A server switched on, on a port of its own, and what an agent needs to reach it. */
async function running(e = editor()) {
  const file = join(mkdtempSync(join(tmpdir(), 'agentshot-mcp-')), 'outside.json')
  const access = new OutsideAccess(file, e, 0)
  servers.push(access)
  await access.set(true)
  return { access, file, editor: e, ...access.setup() }
}
async function connect(url: string, token: string) {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  return client
}
/** A raw request, for the headers a well-behaved client never sends. */
function raw(url: string, headers: Record<string, string>, method = 'POST') {
  return new Promise<{ status: number; body: string }>((ok, fail) => {
    const req = request(url, { method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } }, res => {
      let body = ''
      res.on('data', c => { body += c }); res.on('end', () => ok({ status: res.statusCode!, body }))
    })
    req.on('error', fail)
    req.end(method === 'POST' ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) : undefined)
  })
}

describe('which project a call is about', () => {
  it('is the one opened last when none is named', () => expect(pickProject([A, B])).toBe(B))
  it('is found by title, folder name or folder, whatever the capitals', () => {
    expect(pickProject([A, B], 'holiday')).toBe(A)
    expect(pickProject([A, B], 'LAUNCH-2')).toBe(B)
    expect(pickProject([A, B], '/films/holiday')).toBe(A)
  })
  it('says what is open when the name matches nothing', () => expect(() => pickProject([A, B], 'wedding')).toThrow('No open project is called "wedding". Open: "holiday" (Holiday), "launch-2" (Launch).'))
  it('asks for the folder name when two projects share a title', () => expect(() => pickProject([A, { dir: '/films/holiday-2', title: 'Holiday' }], 'Holiday')).toThrow('More than one open project'))
  it('says so when nothing is open', () => expect(() => pickProject([])).toThrow('No project is open in AgentShot.'))
})

describe('the tools an outside agent sees', () => {
  it('are the editor’s, each taking an optional project, plus projects and add_files', () => {
    const tools = toolList(editor())
    expect(tools.map(t => t.name)).toEqual(['projects', 'add_files', 'seek'])
    const seek = tools.find(t => t.name === 'seek')!
    expect(Object.keys(seek.inputSchema.properties)).toEqual(['project', 't'])
    expect(seek.inputSchema.required).toEqual(['t'])
    expect(tools.find(t => t.name === 'projects')!.inputSchema.properties).toEqual({})
  })
  it('runs a tool on the project named, without passing the name on', async () => {
    const e = editor()
    expect(await callTool(e, 'seek', { project: 'Holiday', t: 3 }, never)).toEqual({ content: [{ type: 'text', text: 'seek {"t":3} in /films/holiday' }] })
    expect((await callTool(e, 'seek', { t: 3 }, never)).content[0]).toEqual({ type: 'text', text: 'seek {"t":3} in /films/launch-2' })
  })
  it('lists the open projects and marks the one used by default', async () => {
    const r = await callTool(editor(), 'projects', {}, never)
    expect((r.content[0] as { text: string }).text).toBe('holiday: "Holiday" in /films/holiday\nlaunch-2: "Launch" in /films/launch-2 (used when no project is given)')
    expect((await callTool(editor({ projects: () => [] }), 'projects', undefined, never)).content[0]).toEqual({ type: 'text', text: 'No project is open in AgentShot.' })
  })
  it('adds a file from anywhere on the computer, by absolute path only', async () => {
    const e = editor(), file = join(mkdtempSync(join(tmpdir(), 'agentshot-mcp-')), 'song.mp3')
    writeFileSync(file, 'x')
    expect(await callTool(e, 'add_files', { path: file, project: 'holiday' }, never)).toEqual({ content: [{ type: 'text', text: 'Added:\nmedia/song.mp3 (music)' }] })
    expect(e.addFiles).toHaveBeenCalledWith('/films/holiday', file)
    expect(await callTool(e, 'add_files', { path: 'song.mp3' }, never)).toMatchObject({ isError: true, content: [{ text: 'Give the absolute path of a file or folder on this computer.' }] })
    expect(await callTool(e, 'add_files', { path: `${file}.missing` }, never)).toMatchObject({ isError: true })
    expect(e.addFiles).toHaveBeenCalledOnce()
  })
  it('answers a failure as something the agent can read', async () => {
    const e = editor({ call: async () => { throw new Error('No clip "intro".') } })
    expect(await callTool(e, 'seek', { t: 1 }, never)).toEqual({ isError: true, content: [{ type: 'text', text: 'No clip "intro".' }] })
    expect(await callTool(e, 'bash', {}, never)).toMatchObject({ isError: true, content: [{ text: 'AgentShot has no tool called bash.' }] })
    expect(await callTool(editor({ projects: () => [] }), 'seek', { t: 1 }, never)).toMatchObject({ isError: true })
  })
})

describe('the server', () => {
  it('is off, and listening nowhere, until switched on', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'agentshot-mcp-')), 'outside.json')
    const access = new OutsideAccess(file, editor(), 0)
    servers.push(access)
    await access.start()
    expect(access.status()).toEqual({ enabled: false, running: false })
    expect(() => access.setup()).toThrow('Switch it on first.')
  })
  it('lets a real MCP client list and call the tools', async () => {
    const image = { type: 'image' as const, data: Buffer.from('jpeg').toString('base64'), mimeType: 'image/jpeg' }
    const s = await running(editor({ call: vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'frame at 2 s' }, image] })) }))
    expect(s.access.status()).toEqual({ enabled: true, running: true, url: s.url })
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    const client = await connect(s.url, s.token)
    expect(client.getInstructions()).toContain('project_state')
    expect((await client.listTools()).tools.map(t => t.name)).toEqual(['projects', 'add_files', 'seek'])
    const r = await client.callTool({ name: 'seek', arguments: { t: 2, project: 'Holiday' } })
    expect(r.content).toEqual([{ type: 'text', text: 'frame at 2 s' }, image])
    expect(s.editor.call).toHaveBeenCalledWith('/films/holiday', 'seek', { t: 2 }, expect.any(AbortSignal))
    await client.close()
  })
  it('refuses anyone without the token, web pages, other hosts and other paths', async () => {
    const s = await running(), auth = { authorization: `Bearer ${s.token}` }
    expect((await raw(s.url, auth)).status).toBe(200)
    expect((await raw(s.url, {})).status).toBe(401)
    expect((await raw(s.url, { authorization: 'Bearer wrong' })).status).toBe(401)
    expect((await raw(s.url, { authorization: s.token })).status).toBe(401)
    expect((await raw(s.url, { ...auth, origin: 'https://evil.example' })).status).toBe(403)
    expect((await raw(s.url, { ...auth, origin: 'http://127.0.0.1' })).status).toBe(403)
    expect((await raw(s.url, { ...auth, host: 'evil.example' })).status).toBe(403)
    expect((await raw(s.url.replace('/mcp', '/'), auth)).status).toBe(404)
    expect((await raw(s.url, auth, 'GET')).status).toBe(405)
    expect(s.editor.call).not.toHaveBeenCalled()
  })
  it('keeps its token where only this user can read it, and its port and token across a restart', async () => {
    const s = await running()
    if (process.platform !== 'win32') expect(statSync(s.file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(s.file, 'utf8')).token).toBe(s.token)
    await s.access.stop()
    const again = new OutsideAccess(s.file, editor(), 0)
    servers.push(again)
    await again.start()
    expect(again.setup()).toMatchObject({ url: s.url, token: s.token })
    expect((await raw(s.url, { authorization: `Bearer ${s.token}` })).status).toBe(200)
  })
  it('forgets the token when switched off, so an agent set up before can’t get back in', async () => {
    const s = await running()
    expect(await s.access.set(false)).toEqual({ enabled: false, running: false })
    expect(JSON.parse(readFileSync(s.file, 'utf8')).token).toBeUndefined()
    await expect(raw(s.url, { authorization: `Bearer ${s.token}` })).rejects.toThrow()
    await s.access.set(true)
    const now = s.access.setup()
    expect(now.token).not.toBe(s.token)
    expect(now.url).toBe(s.url)
    expect((await raw(now.url, { authorization: `Bearer ${s.token}` })).status).toBe(401)
    expect((await raw(now.url, { authorization: `Bearer ${now.token}` })).status).toBe(200)
  })
  it('takes another port when its own is in use', async () => {
    const taken = createServer()
    await new Promise<void>(ok => taken.listen(0, '127.0.0.1', ok))
    try {
      const port = (taken.address() as { port: number }).port
      const access = new OutsideAccess(join(mkdtempSync(join(tmpdir(), 'agentshot-mcp-')), 'outside.json'), editor(), port)
      servers.push(access)
      expect((await access.set(true)).running).toBe(true)
      expect(access.setup().url).not.toContain(`:${port}/`)
    } finally { taken.close() }
  })
  it('gives each agent its own setup: Claude Code’s command and the entry others read', async () => {
    const s = await running()
    expect(s.command).toBe(`claude mcp add --scope user --transport http agentshot ${s.url} --header "Authorization: Bearer ${s.token}"`)
    expect(JSON.parse(s.json)).toEqual({ mcpServers: { agentshot: { type: 'http', url: s.url, headers: { Authorization: `Bearer ${s.token}` } } } })
  })
  it('stops the work when the agent hangs up mid-call', async () => {
    let signal: AbortSignal | undefined
    const s = await running(editor({ call: (_d, _n, _a, sig) => { signal = sig; return new Promise(() => {}) } }))
    const { port } = new URL(s.url)
    const req = request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${s.token}` } })
    req.on('error', () => {})
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'seek', arguments: { t: 1 } } }))
    await vi.waitFor(() => expect(signal).toBeDefined())
    expect(signal!.aborted).toBe(false)
    req.destroy()
    await vi.waitFor(() => expect(signal!.aborted).toBe(true))
  })
})

describe('the editor’s own tools, from outside', () => {
  async function agent(bridge: Record<string, unknown>) {
    const root = mkdtempSync(join(tmpdir(), 'agentshot-mcp-agent-'))
    const a = await startAgent({ dbPath: join(root, 'agent.sqlite'), bridge: bridge as never, memory: new Memory(join(root, 'memory')),
      skills: new Skills({ bundled: join(root, 'none'), profiles: join(root, 'profiles') }), browserPrompt: () => 'browser', onEvent: () => {} })
    return a
  }
  it('are offered without the ones that need AgentShot’s own conversation, a shell or a filmed browser', async () => {
    const a = await agent({ project: () => undefined })
    try {
      const names = a.outside.tools().map(t => t.name)
      for (const n of ['project_state', 'transcript', 'analyze_video', 'look', 'edit_timeline', 'ffmpeg', 'propose_version', 'create_clip', 'export_video', 'remember']) expect(names).toContain(n)
      for (const n of ['ask_user', 'suggest_next', 'demo_layout', 'compose_demo', 'import_media', 'walkthrough_record', 'compose_walkthrough', 'bash', 'read', 'write', 'edit']) expect(names).not.toContain(n)
      // what an MCP client is sent must be plain JSON Schema objects
      for (const t of toolList({ ...editor(), tools: a.outside.tools })) expect(t.inputSchema.type).toBe('object')
    } finally { await a.shutdown() }
  })
  it('run on the project folder the call names, and refuse input that doesn’t fit', async () => {
    const seek = vi.fn()
    const a = await agent({ project: (dir: string) => (dir === '/films/holiday' ? { dir } : undefined), seek })
    try {
      expect(await a.outside.call('/films/holiday', 'seek', { t: 12 }, never)).toEqual({ content: [{ type: 'text', text: 'playhead → 0:12.0' }] })
      expect(seek).toHaveBeenCalledWith('/films/holiday', 12)
      await expect(a.outside.call('/films/holiday', 'seek', { t: 'soon' }, never)).rejects.toThrow(/^seek: t: /)
      await expect(a.outside.call('/films/other', 'seek', { t: 1 }, never)).rejects.toThrow('This project is not open.')
      await expect(a.outside.call('/films/holiday', 'ask_user', {}, never)).rejects.toThrow('AgentShot has no tool called ask_user.')
      expect(seek).toHaveBeenCalledOnce()
    } finally { await a.shutdown() }
  })
})

describe('adding AgentShot to Claude Code', () => {
  it('replaces an older entry, for every folder, with the token as a header', async () => {
    const calls: string[][] = []
    vi.mocked(execFile).mockImplementation(((_bin: string, args: string[], _o: unknown, done: (e: Error | null, out: string) => void) => {
      calls.push(args)
      done(args[1] === 'remove' ? new Error('not found') : null, '')
    }) as never)
    const c = new ClaudeCodeConnection(join(mkdtempSync(join(tmpdir(), 'agentshot-mcp-')), 'claude-code.json'), process.execPath)
    await c.addServer('agentshot', 'http://127.0.0.1:48620/mcp', 'secret')
    expect(calls).toEqual([
      ['mcp', 'remove', '--scope', 'user', 'agentshot'],
      ['mcp', 'add', '--scope', 'user', '--transport', 'http', 'agentshot', 'http://127.0.0.1:48620/mcp', '--header', 'Authorization: Bearer secret'],
    ])
  })
})

describe('the editor inside Claude and ChatGPT (an MCP App)', () => {
  const PAGE = '<!doctype html><title>AgentShot editor</title>'
  /** A real project folder with one file, and an editor that knows it. */
  function withProject() {
    const dir = mkdtempSync(join(tmpdir(), 'agentshot-app-'))
    mkdirSync(join(dir, 'media'))
    writeFileSync(join(dir, 'media', 'talk.mp4'), Buffer.from('0123456789'))
    writeFileSync(join(dir, 'project.json'), '{"secret":true}')
    const project = {
      id: 'p', title: 'Talk', dir, createdAt: 1, notes: [], current: 'v1',
      versions: [{ id: 'v1', path: 'media/talk.mp4', title: 'Original', createdAt: 1, by: 'import' as const }],
      media: { 'media/talk.mp4': { duration: 10, width: 640, height: 360, fps: 30 } as never },
      timeline: { width: 640, height: 360, fps: 30, items: [{ id: 'a', kind: 'media' as const, src: 'media/talk.mp4', in: 0, out: 10 }] },
    }
    return editor({ projects: () => [{ dir, title: 'Talk' }], snapshot: d => (d === dir ? { project, edited: false } : undefined), page: () => PAGE, invoke: vi.fn(async (method: string, args: unknown[]) => ({ method, args })) })
  }
  function get(url: string, headers: Record<string, string> = {}, method = 'GET') {
    return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((ok, fail) => {
      const req = request(url, { method, headers }, res => { let body = ''; res.on('data', c => { body += c }); res.on('end', () => ok({ status: res.statusCode!, body, headers: res.headers })) })
      req.on('error', fail); req.end()
    })
  }
  async function opened() {
    const r = await running(withProject())
    const client = await connect(r.url, r.token)
    const result = await client.callTool({ name: 'open_editor', arguments: {} }) as { isError?: boolean; content: { text: string }[]; structuredContent: { media: string; folder: string; project: { dir: string; title: string } } }
    return { ...r, client, result }
  }

  it('offers open_editor to the model, linked to the page, and the page’s own tool to the page only', () => {
    const tools = toolList(withProject())
    const open = tools.find(t => t.name === 'open_editor')!
    expect(open._meta).toMatchObject({ ui: { resourceUri: EDITOR_URI }, 'openai/outputTemplate': EDITOR_URI })
    const view = tools.find(t => t.name === 'editor_view')!
    expect(view._meta).toMatchObject({ ui: { resourceUri: EDITOR_URI, visibility: ['app'] } })
  })

  it('has no editor where the app can’t show one', () => {
    expect(toolList(editor()).map(t => t.name)).not.toContain('open_editor')
  })

  it('serves the page as an MCP App that may play video from this server only', async () => {
    const r = await running(withProject())
    const client = await connect(r.url, r.token)
    expect((await client.listResources()).resources).toEqual([expect.objectContaining({ uri: EDITOR_URI, mimeType: APP_MIME })])
    const read = await client.readResource({ uri: EDITOR_URI })
    const page = read.contents[0] as { uri: string; mimeType: string; text: string; _meta: Any }
    expect(page).toMatchObject({ uri: EDITOR_URI, mimeType: APP_MIME, text: PAGE })
    expect(page._meta.ui.csp).toEqual({ resourceDomains: [new URL(r.url).origin], frameDomains: [new URL(r.url).origin], connectDomains: [] })
    expect(page._meta.ui.permissions).toEqual({ microphone: {} })
    await expect(client.readResource({ uri: 'ui://agentshot/other.html' })).rejects.toThrow()
  })

  it('opens the editor on the project, with an address its video plays from', async () => {
    const { result, url } = await opened()
    expect(result.isError).toBeFalsy()
    expect(result.content[0].text).toMatch(/editor/i)
    expect(result.structuredContent.media).toMatch(new RegExp(`^${new URL(url).origin}/media/[A-Za-z0-9_-]{20,}/$`))
    expect(result.structuredContent.project).toMatchObject({ title: 'Talk' })
    // when it was opened: the page asks to go beside the chat only then, not each time the chat draws an old card again
    expect(Math.abs((result.structuredContent as unknown as { openedAt: number }).openedAt - Date.now())).toBeLessThan(5000)
    expect(result.structuredContent.folder).toBe(basename(result.structuredContent.project.dir))
  })

  it('plays the film’s files from that address, in ranges, to the page’s frame', async () => {
    const { result } = await opened()
    const base = result.structuredContent.media
    const whole = await get(base + 'media/talk.mp4', { origin: 'https://abc.claudemcpcontent.com' })
    expect(whole).toMatchObject({ status: 200, body: '0123456789' })
    expect(whole.headers['content-type']).toBe('video/mp4')
    // the editor's player loads in CORS mode (its live mix and snapshots read the video): the link says anyone may read it
    expect(whole.headers['access-control-allow-origin']).toBe('*')
    expect(await get(base + 'media/talk.mp4', { range: 'bytes=2-4' })).toMatchObject({ status: 206, body: '234' })
  })

  it('gives out nothing else: other files, other keys, other hosts, writes', async () => {
    const { result, url } = await opened()
    const base = result.structuredContent.media, origin = new URL(url).origin
    expect((await get(base + 'project.json')).status).toBe(404)
    expect((await get(base + '..%2Fproject.json')).status).toBe(404)
    expect((await get(base + 'media/../project.json')).status).toBe(404)
    expect((await get(`${origin}/media/not-the-key/media/talk.mp4`)).status).toBe(404)
    expect((await get(base + 'media/talk.mp4', { host: 'evil.example' })).status).toBe(403)
    expect((await get(base + 'media/talk.mp4', {}, 'POST')).status).toBe(405)
  })

  it('keeps a copy of the page beside the tools, for the launcher to answer with while AgentShot is closed', async () => {
    const r = await running(withProject())
    const client = await connect(r.url, r.token)
    await client.listTools()
    const kept = JSON.parse(readFileSync(join(r.file, '..', 'outside-resources.json'), 'utf8'))
    expect(kept.resources).toEqual([expect.objectContaining({ uri: EDITOR_URI, mimeType: APP_MIME })])
    expect(kept.read[EDITOR_URI]).toEqual(await client.readResource({ uri: EDITOR_URI }))
  })

  it('sends a light copy of a film file through MCP itself, in pieces, for chats that won’t load video from this computer', async () => {
    const e = withProject()
    const dir = e.projects()[0].dir
    const light = join(dir, 'light.mp4')
    writeFileSync(light, Buffer.from('x'.repeat(10)))
    e.preview = vi.fn(async () => light)
    const tools = toolList(e)
    expect(tools.find(t => t.name === 'editor_media')!._meta).toMatchObject({ ui: { visibility: ['app'] } })
    const first = await callTool(e, 'editor_media', { src: 'media/talk.mp4' }, never, 'x', () => 'm/')
    expect(first.isError).toBeFalsy()
    expect(e.preview).toHaveBeenCalledWith(dir, 'media/talk.mp4', never)
    expect(first.structuredContent).toEqual({ mime: 'video/mp4', size: 10, offset: 0, base64: Buffer.from('x'.repeat(10)).toString('base64') })
    const later = await callTool(e, 'editor_media', { src: 'media/talk.mp4', offset: 6 }, never, 'x', () => 'm/')
    expect(later.structuredContent).toMatchObject({ offset: 6, base64: Buffer.from('xxxx').toString('base64') })
    expect((await callTool(e, 'editor_media', { src: 'project.json' }, never, 'x', () => 'm/')).isError).toBe(true)
    expect((await callTool(e, 'editor_media', { src: 'media/talk.mp4', offset: 7 }, never, 'x', () => 'm/')).isError).toBe(true) // not on a piece boundary
    // a picture is sent as it is, not as a copy
    const snap = e.snapshot!(dir)!.project
    snap.media['media/logo.png'] = { duration: 0, width: 10, height: 10 } as never
    writeFileSync(join(dir, 'media', 'logo.png'), Buffer.from('png!'))
    const logo = await callTool(e, 'editor_media', { src: 'media/logo.png' }, never, 'x', () => 'm/')
    expect(logo.structuredContent).toMatchObject({ mime: 'image/png', size: 4, base64: Buffer.from('png!').toString('base64') })
    expect(e.preview).toHaveBeenCalledTimes(2)
  })

  it('runs the film panel’s own calls for the page, on its project, checked as the phone’s are', async () => {
    const e = withProject()
    const dir = e.projects()[0].dir
    const tools = toolList(e)
    expect(tools.find(t => t.name === 'editor_call')!._meta).toMatchObject({ ui: { visibility: ['app'] } })
    const run = (method: string, args: unknown[]) => callTool(e, 'editor_call', { method, args }, never, 'x', () => 'm/')
    const edited = await run('timeline:edit', [dir, [{ op: 'split', at: 2 }]])
    expect(edited.isError).toBeFalsy()
    expect(e.invoke).toHaveBeenCalledWith('timeline:edit', [dir, [{ op: 'split', at: 2 }]])
    expect(edited.structuredContent).toEqual({ value: { method: 'timeline:edit', args: [dir, [{ op: 'split', at: 2 }]] } })
    expect((await run('project:decide', [dir, true])).isError).toBeFalsy()
    // not the panel's: the agent, keys, other projects
    for (const [m, a] of [['agent:send', [dir, { text: 'hi' }]], ['keys:set', ['OPENAI_API_KEY', 'x']], ['project:open', [dir]]] as const) {
      const r = await run(m, [...a])
      expect(r.isError, m).toBe(true)
      expect(r.content[0].text, m).toMatch(/editor can’t/)
    }
    expect((await run('timeline:undo', ['/films/someone-else', false])).isError).toBe(true)
    // checked like the phone's: a malformed edit never reaches the app
    expect((await run('timeline:edit', [dir, [{ op: 'split', at: -5 }]])).isError).toBe(true)
    expect(e.invoke).toHaveBeenCalledTimes(2)
  })

  it('sends thumbnails as pictures the page can show, whichever way its video comes', async () => {
    const e = withProject()
    const dir = e.projects()[0].dir
    const jpg = join(dir, 'thumb.jpg'); writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff]))
    e.invoke = vi.fn(async () => [jpg])
    const r = await callTool(e, 'editor_call', { method: 'media:thumbnails', args: [dir, 'media/talk.mp4', 1] }, never, 'x', () => 'm/')
    expect(r.structuredContent).toEqual({ value: ['data:image/jpeg;base64,/9j/'] })
  })

  it('takes a voiceover recorded in the page as base64, for the app as bytes', async () => {
    const e = withProject()
    e.invoke = vi.fn(async () => ({ src: 'voiceovers/a.webm' }))
    const r = await callTool(e, 'editor_call', { method: 'voiceover:save', args: ['token-1', Buffer.from('opus').toString('base64'), [0.1, 0.5]] }, never, 'x', () => 'm/')
    expect(r.isError).toBeFalsy()
    const [, args] = vi.mocked(e.invoke!).mock.calls[0]
    expect(args[0]).toBe('token-1')
    expect(Buffer.from(args[1] as Uint8Array).toString()).toBe('opus')
    expect(args[2]).toEqual([0.1, 0.5])
  })

  it('forgets every address when switched off', async () => {
    const { result, access } = await opened()
    await access.set(false); await access.set(true)
    const port = new URL(access.url).port
    expect((await get(result.structuredContent.media.replace(/:\d+\//, `:${port}/`) + 'media/talk.mp4')).status).toBe(404)
  })
  it('doesn’t count the page’s own calls as an agent at work: it looks again every few seconds', async () => {
    const e = withProject()
    const seen = vi.fn(); e.seen = seen
    const dir = e.projects()[0].dir
    await callTool(e, 'editor_view', {}, never, 'Chat', () => 'm/')
    await callTool(e, 'editor_call', { method: 'timeline:edit', args: [dir, [{ op: 'split', at: 2 }]] }, never, 'Chat', () => 'm/')
    await callTool(e, 'editor_media', { src: 'project.json' }, never, 'Chat', () => 'm/')
    expect(seen).not.toHaveBeenCalled()
    // the agent opening the editor, or using a tool, is
    await callTool(e, 'open_editor', {}, never, 'Chat', () => 'm/')
    await callTool(e, 'seek', { t: 1 }, never, 'Chat', () => 'm/')
    expect(seen.mock.calls.map(c => c[2])).toEqual(['open_editor', 'seek'])
  })

  it('shows only this project’s files in the file manager, however the path is written', async () => {
    const e = withProject()
    const dir = e.projects()[0].dir
    const run = (file: string) => callTool(e, 'editor_call', { method: 'export:reveal', args: [file] }, never, 'x', () => 'm/')
    expect((await run(join(dir, 'exports', 'film.mp4'))).isError).toBeFalsy()
    expect(e.invoke).toHaveBeenLastCalledWith('export:reveal', [join(dir, 'exports', 'film.mp4')])
    for (const out of [`${dir}/../../etc/hosts`, `${dir}/exports/../../elsewhere/film.mp4`, 'exports/film.mp4', `${dir}-other/film.mp4`]) {
      const r = await run(out)
      expect(r.isError, out).toBe(true)
      expect(r.content[0].text, out).toMatch(/only show this project/)
    }
    expect(e.invoke).toHaveBeenCalledTimes(1)
  })

  it('from somewhere else (through the bridge: a chat on the web, a cloud lessee): nothing of this computer’s own', async () => {
    const e = withProject()
    const dir = e.projects()[0].dir
    // no add_files, listed or called: it copies any path on this computer
    expect(toolList(e, true).map(t => t.name)).not.toContain('add_files')
    expect(toolList(e).map(t => t.name)).toContain('add_files')
    const file = join(dir, 'media', 'talk.mp4')
    const added = await callTool(e, 'add_files', { path: file }, never, 'Chat', () => 'm/', true)
    expect(added).toMatchObject({ isError: true, content: [{ text: 'AgentShot has no tool called add_files.' }] })
    expect(e.addFiles).not.toHaveBeenCalled()
    // no file manager, no save dialog: there is no screen there to show them on
    const run = (method: string, args: unknown[], remote: boolean) => callTool(e, 'editor_call', { method, args }, never, 'Chat', () => 'm/', remote)
    for (const [m, a] of [['project:reveal', [dir]], ['project:revealFile', [dir, 'media/talk.mp4']], ['project:downloadFile', [dir, 'media/talk.mp4']], ['export:reveal', [join(dir, 'film.mp4')]]] as const) {
      const r = await run(m, [...a], true)
      expect(r.isError, m).toBe(true)
      expect(r.content[0].text, m).toBe('Do this in the AgentShot app.')
    }
    expect(e.invoke).not.toHaveBeenCalled()
    // editing is the same from anywhere; and on this computer those calls still work
    expect((await run('timeline:edit', [dir, [{ op: 'split', at: 2 }]], true)).isError).toBeFalsy()
    expect((await run('project:revealFile', [dir, 'media/talk.mp4'], false)).isError).toBeFalsy()
  })
})

describe('AgentShot’s guides, for agents outside the app', () => {
  const guides = [{ id: 'short-form', description: 'Vertical videos for Reels, TikTok and Shorts.' }, { id: 'motion-design', description: 'Title cards and lower thirds.' }, { id: 'house-style', description: 'Yellow captions.', own: true }]
  const withGuides = (over: Partial<Editor> = {}) => editor({
    tools: () => [{ name: 'create_clip', description: 'Make a motion clip.', parameters: { type: 'object', properties: {} } }],
    guides: () => guides,
    guide: vi.fn((id: string, file?: string) => { if (id === 'nope') throw new Error('No guide called "nope".'); return `guide ${id}${file ? ` file ${file}` : ''}` }),
    ...over,
  })

  it('lists every guide in read_guide’s description, so an agent knows them from the start', () => {
    const t = toolList(withGuides()).find(x => x.name === 'read_guide')!
    expect(t.description).toMatch(/Read the one that fits before that kind of work/)
    for (const g of guides.filter(x => !x.own)) expect(t.description).toContain(`${g.id}: ${g.description}`)
    expect(t.description).toContain('house-style (the user’s own)')
    expect(t.inputSchema.properties).toHaveProperty('name')
    expect(t.inputSchema.properties).toHaveProperty('file')
    expect(t.inputSchema.properties).not.toHaveProperty('project') // a guide isn't about one project
  })

  it('has no read_guide where there are no guides', () => {
    expect(toolList(editor()).map(t => t.name)).not.toContain('read_guide')
    expect(toolList(withGuides({ guides: () => [] })).map(t => t.name)).not.toContain('read_guide')
  })

  it('reads a guide, and a file it names, without needing an open project', async () => {
    const e = withGuides({ projects: () => [] })
    expect((await callTool(e, 'read_guide', { name: 'short-form' }, never)).content[0]).toEqual({ type: 'text', text: 'guide short-form' })
    expect((await callTool(e, 'read_guide', { name: 'short-form', file: 'references/captions.md' }, never)).content[0]).toEqual({ type: 'text', text: 'guide short-form file references/captions.md' })
    expect(e.guide).toHaveBeenCalledWith('short-form', 'references/captions.md')
    const bad = await callTool(e, 'read_guide', { name: 'nope' }, never)
    expect(bad.isError).toBe(true)
  })

  it('says to read motion-design the first time a clip is made without it, once', async () => {
    const e = withGuides()
    const first = await callTool(e, 'create_clip', {}, never)
    expect(first.content.at(-1)).toMatchObject({ type: 'text', text: expect.stringMatching(/read_guide motion-design/) })
    const again = await callTool(e, 'create_clip', {}, never)
    expect(JSON.stringify(again)).not.toMatch(/read_guide motion-design/)
    // read first: no reminder
    const e2 = withGuides()
    await callTool(e2, 'read_guide', { name: 'motion-design' }, never)
    expect(JSON.stringify(await callTool(e2, 'create_clip', {}, never))).not.toMatch(/read_guide motion-design/)
  })

  it('tells agents in the server’s instructions to read the guide that fits', async () => {
    const r = await running(withGuides())
    const c = await connect(r.url, r.token)
    expect(c.getInstructions()).toMatch(/read_guide/)
  })
})

describe('the editor’s projects (switching, and a new one)', () => {
  function withRecent() {
    const root = mkdtempSync(join(tmpdir(), 'agentshot-recent-'))
    const mk = (name: string, title: string, thumb: boolean) => {
      const dir = join(root, name); mkdirSync(join(dir, 'media'), { recursive: true })
      if (thumb) writeFileSync(join(dir, 'thumb.jpg'), Buffer.from([0xff, 0xd8, 0xff]))
      return { id: name, dir, title, openedAt: 1, ...(thumb ? { thumb: join(dir, 'thumb.jpg') } : {}) }
    }
    const a = mk('launch', 'Launch', true), b = mk('holiday', 'Holiday', false)
    const open = [{ dir: a.dir, title: a.title }]
    const project = (dir: string, title: string) => ({ id: 'p', title, dir, createdAt: 1, notes: [], current: 'v1', versions: [{ id: 'v1', path: 'media/x.mp4', title: 'Original', createdAt: 1, by: 'import' as const }], media: {}, timeline: { width: 640, height: 360, fps: 30, items: [] } })
    const openProject = vi.fn(async (dir: string) => { open.push({ dir, title: dir === b.dir ? 'Holiday' : '?' }) })
    const e = editor({
      projects: () => open,
      snapshot: d => (open.some(p => p.dir === d) ? { project: project(d, open.find(p => p.dir === d)!.title) as never, edited: false } : undefined),
      page: () => '<!doctype html>',
      recent: () => [a, b],
      openProject,
    })
    return { e, a, b, openProject }
  }

  it('lists the recent projects for the page, newest first, with a picture of each where there is one', async () => {
    const { e, a } = withRecent()
    expect(toolList(e).find(t => t.name === 'editor_projects')!._meta).toMatchObject({ ui: { visibility: ['app'] } })
    const r = await callTool(e, 'editor_projects', {}, never, 'x', () => 'm/')
    expect(r.structuredContent).toEqual({ projects: [
      { folder: 'launch', title: 'Launch', openedAt: 1, thumb: 'data:image/jpeg;base64,/9j/' },
      { folder: 'holiday', title: 'Holiday', openedAt: 1 },
    ], newProject: false })
    expect(a.dir).toBeTruthy()
  })

  it('opens a recent project that isn’t open yet when the page switches to it', async () => {
    const { e, b, openProject } = withRecent()
    const r = await callTool(e, 'editor_view', { project: 'holiday', open: true }, never, 'x', () => 'm/')
    expect(r.isError).toBeFalsy()
    expect(openProject).toHaveBeenCalledWith(b.dir)
    expect((r.structuredContent as { folder: string }).folder).toBe('holiday')
  })

  it('opens nothing that isn’t one of the recent projects', async () => {
    const { e, openProject } = withRecent()
    expect((await callTool(e, 'editor_view', { project: 'secret', open: true }, never, 'x', () => 'm/')).isError).toBe(true)
    expect(openProject).not.toHaveBeenCalled()
  })
})

describe('the editor’s projects where there is no list (a cloud worker), and pictures from elsewhere', () => {
  it('lists nothing on a cloud worker (its recent projects are everyone’s who leased it; remote-mcp lists a person’s own)', async () => {
    const e = editor({ snapshot: () => undefined, page: () => '' }) // no recent(): as on a worker
    const r = await callTool(e, 'editor_projects', {}, never, 'x', () => 'm/')
    expect(r.structuredContent).toEqual({ projects: [], newProject: false })
  })
  it('never reads a picture from outside the project’s own folder', async () => {
    const e = editor({ snapshot: () => undefined, page: () => '', recent: () => [{ id: 'a', title: 'A', dir: '/films/a', openedAt: 1, thumb: '/etc/passwd' }] })
    const r = await callTool(e, 'editor_projects', {}, never, 'x', () => 'm/')
    expect(r.structuredContent).toEqual({ projects: [{ folder: 'a', title: 'A', openedAt: 1 }], newProject: false })
  })
})

describe('switching in the editor counts as opening the project', () => {
  it('makes the project switched to the one opened last, so calls naming none get it', async () => {
    const a = { dir: '/films/a', title: 'A' }, b = { dir: '/films/b', title: 'B' }
    const open = [a, b] // b opened last
    const project = (dir: string) => ({ id: 'p', title: dir, dir, createdAt: 1, notes: [], current: 'v1', versions: [{ id: 'v1', path: 'media/x.mp4', title: 'Original', createdAt: 1, by: 'import' as const }], media: {}, timeline: { width: 640, height: 360, fps: 30, items: [] } })
    const openProject = vi.fn(async (dir: string) => { const i = open.findIndex(p => p.dir === dir); open.push(...open.splice(i, 1)) })
    const e = editor({ projects: () => open, snapshot: d => ({ project: project(d) as never, edited: false }), page: () => '', recent: () => [], openProject })
    // the page looking again names its project, but isn't switching
    await callTool(e, 'editor_view', { project: 'a' }, never, 'x', () => 'm/')
    expect(openProject).not.toHaveBeenCalled()
    await callTool(e, 'editor_view', { project: 'a', open: true }, never, 'x', () => 'm/')
    expect(openProject).toHaveBeenCalledWith('/films/a')
    const after = await callTool(e, 'editor_view', {}, never, 'x', () => 'm/')
    expect((after.structuredContent as { folder: string }).folder).toBe('a')
    // already the one opened last: nothing to do
    openProject.mockClear()
    await callTool(e, 'editor_view', { project: 'a', open: true }, never, 'x', () => 'm/')
    expect(openProject).not.toHaveBeenCalled()
    // the model opening the editor on one is opening it too
    await callTool(e, 'open_editor', { project: 'b' }, never, 'x', () => 'm/')
    expect(openProject).toHaveBeenCalledWith('/films/b')
  })
})

describe('the editor from a chat on the web', () => {
  it('starts making the videos’ light copies as it opens, so playing needn’t wait; not for a chat on this computer', async () => {
    const project = { id: 'p', title: 'Reel', dir: '/films/reel', notes: [], current: 'v2', versions: [{ id: 'v1', path: 'media/a.mp4', title: 'Original', createdAt: 1, by: 'import' as const }, { id: 'v2', path: 'renders/cut.mp4', title: 'Cut', createdAt: 2, by: 'agent' as const }], media: { 'media/a.mp4': {}, 'media/song.mp3': {} }, timeline: { width: 640, height: 360, fps: 30, items: [] } }
    const preview = vi.fn(async () => '/cache/x.mp4')
    const e = editor({ projects: () => [{ dir: project.dir, title: 'Reel' }], snapshot: () => ({ project: project as never, edited: false }), page: () => '', preview })
    await callTool(e, 'open_editor', {}, never, 'x', () => 'm/', true)
    expect(preview.mock.calls.map(c => (c as unknown[])[1]).sort()).toEqual(['media/a.mp4', 'renders/cut.mp4'])
    preview.mockClear()
    await callTool(e, 'open_editor', {}, never, 'x', () => 'm/')
    await callTool(e, 'editor_view', {}, never, 'x', () => 'm/', true)
    expect(preview).not.toHaveBeenCalled()
  })
})
