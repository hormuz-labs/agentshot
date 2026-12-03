// AgentShot in Claude and ChatGPT (on the web, on a phone, anywhere): an MCP server on the internet. A person connects
// AgentShot in the chat and signs in on Clerk (OAuth, as MCP has it: this server names Clerk as where its tokens come
// from). Their tools run on their own cloud worker, the same tools AgentShot's MCP server on a computer has
// (src/main/mcp.ts, through the bridge's outside:tools / outside:call); the editor is the same page
// (scripts/build-mcp-app.mjs), its video streamed from their worker through signed links here.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename } from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, McpError, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { APP_MIME, EDITOR_URI, mediaUrl, relOf } from '../../src/shared/editor-view.ts'
import { AccountError, type People, type Person } from './people.ts'
import { media, rpc, upload, WorkerError, type Worker } from './worker.ts'
import { readLink, readUpload, signLink, signUpload } from './links.ts'
import { ICON_ICO, ICON_PNG, ICON_SIZE } from './icon.ts'

/** What a cloud worker puts where the page's files are (src/main/mcp.ts WORKER_MEDIA). */
const WORKER_MEDIA = 'agentshot-worker-media:/'

const INSTRUCTIONS =
  'AgentShot is a video editor. Its tools edit the user\'s AgentShot projects, which live in their AgentShot cloud space.\n' +
  '- projects lists them, newest first. Every other tool takes "project" (a name from that list); without it, the newest is used.\n' +
  '- When the user wants to see, play or review a film, or edit it by hand, call open_editor: it shows AgentShot\'s editor in the chat.\n' +
  '- Start with project_state. Know the footage before deciding: transcript, analyze_video, speakers, look.\n' +
  '- How AgentShot does each kind of work well (Reels and Shorts, talking heads, promos, titles, music, cleanup…) is in its guides: read the one that fits with read_guide before that kind of work (its description lists them).\n' +
  '- Plain cuts, trims, reordering and volume: edit_timeline. Anything else: ffmpeg, then propose_version; the user keeps it or sends it back in the editor.\n' +
  '- Titles, lower thirds and styled word-by-word captions: create_clip (overlay: true for overlays) + insert_clip or overlay_clip. To revise a clip, call create_clip again with the same id.\n' +
  '- Export: export_video produces a finished MP4 (with optional burned or .srt captions) and returns download links the user can click.\n' +
  '- A video the user gives as a link (or a file the chat gives a link to): add_video brings it in, as a new project or into one.\n' +
  '- A file the user attached in this chat can\'t be passed to these tools. Open the editor (open_editor) and ask them to drop it there: its start screen, or Add files in its header, sends it to their AgentShot space.'

type Any = Record<string, any>
type Tool = { name: string; description?: string; inputSchema: Any; _meta?: Any }
type Options = {
  /** where this server is on the internet, e.g. https://mcp.agentshot.si */
  publicUrl: string
  /** Clerk's address, which gives the tokens */
  clerk: string
  people: People
  /** signs video links */
  secret: string
  /** the editor page (one HTML file) */
  page(): string
  /** how long a video link plays (ms) */
  linkMs?: number
  /** how long to wait for a worker restarting into the person's space, and how often to ask again */
  retry?: { totalMs: number; stepMs: number }
  /** The tools a cloud worker lists, as this server ships them (remote-mcp/tools.json, made from the app's code): a chat
   *  gets them at once, with no worker leased yet. Without it, each person's worker is asked. */
  tools?: Tool[]
  /** brings a video in from a link (add_video): see intake.ts */
  addVideo?(worker: Worker, url: string, dir?: string): Promise<{ dir: string; title?: string }>
}

const ADD_VIDEO: Tool = {
  name: 'add_video',
  description: 'Bring a video (or a picture or sound) into AgentShot from a link: an https address the user gave, or a link the chat gives for a file. Without project it becomes a new project; with project it is added to that one. Returns the project. A file attached in the chat with no link to it can\'t come this way: open_editor, and the user drops it in the editor.',
  inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'https address of the file' }, project: { type: 'string', description: 'add it to this project (a name from projects)' } }, required: ['url'] },
}

// The editor page sends a file it was given (dropped, or picked on this device) straight here: a link for that one
// file, then the bytes, which go on to the person's worker as they arrive. For the page only.
const UPLOAD_START: Tool = {
  name: 'upload_start',
  description: 'For the editor page only: where to send a file the user chose, as a new project or into one.',
  inputSchema: { type: 'object', properties: { name: { type: 'string' }, size: { type: 'number' }, project: { type: 'string' } }, required: ['name', 'size'] },
  _meta: { ui: { resourceUri: EDITOR_URI, visibility: ['app'] } },
}
const MAX_UPLOAD = 4 * 1024 ** 3
/** A name the worker takes (the bridge's rule). */
const fileName = (name: unknown) => typeof name === 'string' && /^[^/\\\x00-\x1f]{1,180}$/.test(name) && !name.startsWith('.') && !name.includes(':')

/** Extracts exported files inside [dir] from export_video's reply and appends signed browser download links. */
function withExportLinks(result: Any, dir: string, mediaBase: string): Any {
  if (result?.isError || !Array.isArray(result?.content)) return result
  const first = result.content.find((b: Any) => b?.type === 'text' && typeof b.text === 'string')
  if (!first) return result
  const m = /^Exported (.+?)(?: and (.+?))?\.$/.exec(first.text.trim())
  if (!m) return result
  const links = [m[1], m[2]].filter((s): s is string => !!s).map(abs => {
    const rel = relOf(dir, abs)
    return rel ? `[Download ${basename(rel)}](${mediaUrl(mediaBase, rel)}?download=1)` : undefined
  }).filter((s): s is string => !!s)
  if (!links.length) return result
  return { ...result, content: result.content.map((b: Any) => b === first ? { ...b, text: `${b.text}\n${links.join('\n')}` } : b) }
}

export function remoteMcp(o: Options) {
  const base = o.publicUrl.replace(/\/+$/, '')
  const resource = `${base}/mcp`
  const metadata = `${base}/.well-known/oauth-protected-resource/mcp`
  const linkMs = o.linkMs ?? 6 * 60 * 60_000
  // every worker runs the same AgentShot: its tools, as one gave them, for an hour
  // as shipped, with what this server adds: a chat waits for none of it
  const shipped = o.tools && [...o.tools.filter(t => t.name !== 'add_files'), ADD_VIDEO, UPLOAD_START]
  // else as each person's worker gives them: kept for that person only (a guide list may hold their own skills)
  const asked = new Map<string, { list: Tool[]; until: number }>()

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
    res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))

  const retry = o.retry ?? { totalMs: 75_000, stepMs: 1500 }
  /** The worker answers for the person. A stateless worker restarts into the person's space when it is leased: while
   *  it says it's opening it (503, said before doing anything) or can't be reached at all mid-restart (nothing of the
   *  request went), ask the same one again for a while. Leasing again then would move the lease and restart it once
   *  more. Leased again: when it says the lease is no longer theirs (401, before doing anything), or still can't be
   *  reached after the wait; always asking for the same worker back. A call that broke off halfway may have run, and
   *  is never sent again. [whole]: the request can be sent again after a refusal (not a file sent as it arrives). */
  async function onWorker<T>(person: Person, token: string | undefined, run: (w: Worker) => Promise<T>, whole = true): Promise<T> {
    let w = await o.people.worker(person, token)
    const until = Date.now() + retry.totalMs
    let leasedAgain = false
    let authRetries = 0
    for (let step = 1; ; step++) {
      try { return await run(w) } catch (e) {
        if (!(e instanceof WorkerError)) throw e
        if (whole && e.status === 401 && !leasedAgain) { leasedAgain = true; w = await o.people.worker(person, token, true); continue }
        // a worker that just refused an expired lease may not have heard about the new lease yet (e.g. an older worker
        // still inside its heartbeat-refresh cooldown): wait briefly and retry the fresh lease before giving up
        if (whole && e.status === 401 && leasedAgain && authRetries < 2 && Date.now() + retry.stepMs < until) {
          authRetries++
          await new Promise(ok => setTimeout(ok, Math.min(retry.stepMs * (authRetries + 1), retry.stepMs * 4)))
          continue
        }
        const waitable = e.unsent || (whole && e.status === 503)
        if (waitable && Date.now() + retry.stepMs < until) {
          await new Promise(ok => setTimeout(ok, Math.min(retry.stepMs * step, retry.stepMs * 4)))
          continue
        }
        if (e.unsent && !leasedAgain) { leasedAgain = true; w = await o.people.worker(person, token, true); continue }
        throw e
      }
    }
  }

  async function toolList(person: Person, token: string) {
    if (shipped) return shipped
    const had = asked.get(person.sub)
    if (had && had.until > Date.now()) return had.list
    const list = await onWorker(person, token, w => rpc(w, 'outside:tools', [])) as Tool[]
    const mine = [...list.filter(t => t.name !== 'add_files'), ADD_VIDEO, UPLOAD_START]
    if (asked.size > 10_000) asked.clear()
    asked.set(person.sub, { list: mine, until: Date.now() + 60 * 60_000 })
    return mine
  }

  type Recent = { dir: string; title?: string; openedAt?: number; thumb?: string }[]
  // each call names a project, and the worker is far: the list of their projects is kept a few seconds, not asked for
  // before every call (an editor looks again every few seconds)
  const lists = new Map<string, { list: Recent; until: number }>()
  async function recentOf(person: Person, token: string, fresh = false) {
    const kept = lists.get(person.sub)
    if (kept && !fresh && kept.until > Date.now()) return kept.list
    const list = await onWorker(person, token, w => rpc(w, 'project:recent', [])) as Recent
    if (lists.size > 10_000) lists.clear()
    lists.set(person.sub, { list, until: Date.now() + 5000 })
    return list
  }
  const named = (recent: Recent, name: string) => recent.some(p => p.dir === name || basename(p.dir).toLowerCase() === name.toLowerCase() || p.title?.toLowerCase() === name.toLowerCase())
  /** Which of their projects a call is about: named (folder, its name, or title), else the newest. */
  function pick(recent: Recent, name?: string) {
    if (!recent.length) throw new Error('There are no projects yet. Ask the user for a video: a link, or a file attached here, then add_video.')
    if (!name) return recent[0]
    const same = (a?: string) => !!a && a.toLowerCase() === name.toLowerCase()
    const found = recent.filter(p => p.dir === name || same(basename(p.dir)) || same(p.title))
    if (found.length === 1) return found[0]
    const names = recent.slice(0, 20).map(p => `"${basename(p.dir)}"${p.title ? ` (${p.title})` : ''}`).join(', ')
    throw new Error(found.length ? `More than one project is called "${name}". Use the folder name: ${names}.` : `No project is called "${name}". There are: ${names}.`)
  }

  async function call(person: Person, token: string, name: string, input: Any) {
    const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) })
    try {
      const { project, ...args } = input || {}
      // a guide is about no project (there may be none yet): read on the worker as it is
      if (name === 'read_guide') {
        return await onWorker(person, token, w => rpc(w, 'outside:guide', typeof args.file === 'string' && args.file ? [String(args.name), args.file] : [String(args.name)])) as Any
      }
      let recent = await recentOf(person, token, name === 'projects')
      // named, and not in the list kept: made since (an upload, maybe through the other copy of this server)
      if (typeof project === 'string' && project && !named(recent, project)) recent = await recentOf(person, token, true)
      // none yet: maybe one has just arrived
      else if (!recent.length) recent = await recentOf(person, token, true)
      // the editor page's project menu: theirs only (the bridge lists a person's own), each picture through a signed link
      if (name === 'editor_projects') {
        const all = await recentOf(person, token, true)
        const projects = all.map(p => ({
          folder: basename(p.dir), title: p.title || basename(p.dir), ...(p.openedAt ? { openedAt: p.openedAt } : {}),
          ...(p.thumb ? { thumb: `${base}/media/${signLink(o.secret, { sub: person.sub, dir: p.dir, exp: Date.now() + linkMs, key: o.people.keyOf(person.sub) })}/thumb.jpg` } : {}),
        }))
        return { content: [{ type: 'text', text: `${projects.length} projects.` }], structuredContent: { projects, newProject: true } }
      }
      if (name === 'projects') {
        return text(recent.length ? recent.map((p, i) => `${basename(p.dir)}: "${p.title || basename(p.dir)}"${i === 0 ? ' (used when no project is given)' : ''}`).join('\n') : 'No projects yet.')
      }
      if (name === 'upload_start') {
        if (!fileName(args.name)) throw new Error('That file name can’t be used. Rename the file and try again.')
        const size = Number(args.size)
        if (!Number.isSafeInteger(size) || size <= 0) throw new Error('The file is empty.')
        if (size > MAX_UPLOAD) throw new Error('The file is over 4 GB, more than AgentShot takes at once.')
        const dir = typeof project === 'string' && project ? pick(recent, project).dir : undefined
        const url = `${base}/upload/${signUpload(o.secret, { sub: person.sub, name: args.name, size, ...(dir ? { dir } : {}), exp: Date.now() + 60 * 60_000, key: o.people.keyOf(person.sub) })}`
        return { content: [{ type: 'text', text: 'Send the file there.' }], structuredContent: { url } }
      }
      // no projects yet: the editor opens on its start screen, to bring a video in
      if ((name === 'open_editor' || name === 'editor_view') && !recent.length) {
        return { content: [{ type: 'text', text: 'The editor is open on its start screen: there are no projects yet. The user can drop a video there, or give a link (add_video).' }], structuredContent: { start: true, upload: true, ...(name === 'open_editor' ? { openedAt: Date.now() } : {}) } }
      }
      if (name === 'add_video') {
        if (!o.addVideo) throw new Error('Adding videos isn’t available here.')
        if (typeof args.url !== 'string') throw new Error('Give the video’s https address.')
        const dir = typeof project === 'string' && project ? pick(recent, project).dir : undefined
        const made = await onWorker(person, token, w => o.addVideo!(w, args.url, dir))
        lists.delete(person.sub)
        return text(`Added to "${basename(made.dir)}"${made.title ? ` (${made.title})` : ''}. Use project "${basename(made.dir)}".`)
      }
      const p = pick(recent, typeof project === 'string' && project ? project : undefined)
      // the editor switching to a project (its menu, or the model opening it on one): opening it on the worker, so it is
      // their newest and calls naming none are about it, not the one before (not the page looking again: it names its own)
      if ((name === 'open_editor' || (name === 'editor_view' && args.open === true)) && typeof project === 'string' && project && recent[0]?.dir !== p.dir) {
        await onWorker(person, token, w => rpc(w, 'project:open', [p.dir], 60_000))
        lists.delete(person.sub)
      }
      // a tool call may run a while (a render); a chat gives up after a few minutes, so this does too
      const result = await onWorker(person, token, w => rpc(w, 'outside:call', [p.dir, name, args], 5 * 60_000)) as Any
      const mediaBase = () => `${base}/media/${signLink(o.secret, { sub: person.sub, dir: p.dir, exp: Date.now() + linkMs, key: o.people.keyOf(person.sub) })}/`
      // the page's files: through links signed here for this person and project
      if (result?.structuredContent?.media === WORKER_MEDIA) {
        result.structuredContent.media = mediaBase()
        result.structuredContent.upload = true
      }
      if (name === 'export_video') return withExportLinks(result, p.dir, mediaBase())
      return result
    } catch (e) {
      console.error(`${name} for ${person.sub}:`, (e as Error).message)
      return text((e as Error).message || 'That didn’t work.', true)
    }
  }

  function page() {
    // the page plays and shows files from here, and sends nothing anywhere else; Voiceover asks for the microphone
    const csp = { resourceDomains: [base], frameDomains: [base], connectDomains: [base] }
    return { contents: [{ uri: EDITOR_URI, mimeType: APP_MIME, text: o.page(), _meta: { ui: { csp, permissions: { microphone: {} }, prefersBorder: false } } }] }
  }

  async function mcp(req: IncomingMessage, res: ServerResponse) {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1]
    let person: Person | undefined
    // Clerk not answering isn't "signed out": the chat would drop the connection and make them sign in again
    try { person = token ? await o.people.who(token) : undefined } catch {
      return json(res, 503, { error: 'AgentShot can’t check who is signed in just now. Try again in a moment.' }, { 'retry-after': '5' })
    }
    // not signed in (or no longer): where to sign in, as MCP has it
    if (token && !person) console.error('a token Clerk didn’t know')
    if (!token || !person) return json(res, 401, { error: 'Connect AgentShot to sign in.' }, { 'www-authenticate': `Bearer resource_metadata="${metadata}"` })
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' }, { allow: 'POST' })
    const icons = [{ src: `${base}/icon.png`, mimeType: 'image/png', sizes: [ICON_SIZE] }]
    const server = new Server({ name: 'agentshot', title: 'AgentShot', version: '1', websiteUrl: 'https://agentshot.si', icons }, { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS })
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      try { return { tools: await toolList(person, token) } } catch (e) { console.error(`tools/list for ${person.sub}:`, (e as Error).message); throw new McpError(-32000, e instanceof AccountError || e instanceof WorkerError ? e.message : 'AgentShot couldn’t list its tools.') }
    })
    server.setRequestHandler(CallToolRequestSchema, async r => call(person, token, r.params.name, r.params.arguments || {}) as never)
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [{ uri: EDITOR_URI, name: 'AgentShot editor', title: 'AI video editor', mimeType: APP_MIME, icons }] }))
    server.setRequestHandler(ReadResourceRequestSchema, async r => {
      if (r.params.uri !== EDITOR_URI) throw new McpError(-32002, `No resource ${r.params.uri}.`)
      return page()
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => { void transport.close(); void server.close() })
    await server.connect(transport)
    // which calls came, and what was said back when one was refused (for finding what a chat does differently)
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    let body: unknown
    try { body = JSON.parse(raw) } catch { body = undefined }
    const methods = (Array.isArray(body) ? body : [body]).map(m => (m as { method?: string })?.method).filter(Boolean)
    const end = res.end.bind(res) as (...a: unknown[]) => ServerResponse
    res.end = ((...a: unknown[]) => {
      if (res.statusCode >= 400) console.error(`refused ${methods.join(',') || '?'} (${res.statusCode}): ${String(a[0] ?? '').slice(0, 300)} · protocol ${req.headers['mcp-protocol-version'] ?? '-'} · accept ${req.headers.accept ?? '-'}`)
      return end(...a)
    }) as typeof res.end
    if (methods.length) console.log(`  ${methods.join(',')}`)
    await transport.handleRequest(req, res, body)
  }

  async function file(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405, { allow: 'GET, HEAD' }).end()
    const m = /^\/media\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/(.+)$/.exec(path)
    const link = m && readLink(o.secret, m[1])
    if (!m || !link) return res.writeHead(404).end()
    let rel: string
    try { rel = decodeURIComponent(m[2]) } catch { return res.writeHead(404).end() }
    if (rel.split('/').some(s => !s || s === '..' || s.startsWith('.'))) return res.writeHead(404).end()
    const download = query.get('download') === '1'
    const pass = ['range', 'if-range', 'if-none-match', 'if-match']
    const headers = Object.fromEntries(pass.filter(h => typeof req.headers[h] === 'string').map(h => [h, req.headers[h] as string]))
    if (link.key) o.people.know(link.sub, link.key)
    try {
      const up = await onWorker({ sub: link.sub }, undefined, async w => {
        // the page plays them: a video's light copy, as the file itself comes from the worker at about its own rate
        // and would stutter (a download is the full original file)
        const r = await media(w, link.dir, rel, headers, req.method, !download)
        if (r.statusCode === 401 || r.statusCode === 503) { r.resume(); throw new WorkerError(r.statusCode, r.statusCode === 401 ? 'lease moved' : 'opening the space') }
        return r
      })
      const keep = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']
      const safeName = basename(rel).replace(/["\\\r\n]/g, '_')
      res.writeHead(up.statusCode || 502, {
        ...Object.fromEntries(keep.filter(h => up.headers[h] != null).map(h => [h, String(up.headers[h])])),
        ...(download ? { 'content-disposition': `attachment; filename="${safeName}"` } : {}),
        'cache-control': 'private, max-age=300',
        'access-control-allow-origin': '*',
      })
      up.pipe(res)
      res.on('close', () => up.destroy())
      // the worker went away halfway: the player hears of it and asks again from where it was, instead of waiting
      up.on('error', () => res.destroy())
      up.on('close', () => { if (!up.complete) res.destroy() })
    } catch { if (!res.headersSent) res.writeHead(502).end(); else res.destroy() }
  }

  /** PUT /upload/<link>: the file a page was given a link for, on to the person's worker as it arrives. */
  async function take(req: IncomingMessage, res: ServerResponse, path: string) {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'PUT, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' }
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
    if (req.method !== 'PUT') return json(res, 405, { error: 'Use PUT.' }, { ...cors, allow: 'PUT, OPTIONS' })
    const u = readUpload(o.secret, path.slice('/upload/'.length))
    if (!u) return json(res, 404, { error: 'This upload link has run out. Choose the file again.' }, cors)
    if (Number(req.headers['content-length']) !== u.size) return json(res, 400, { error: 'The file isn’t the size the page said.' }, cors)
    try {
      if (u.key) o.people.know(u.sub, u.key)
      // the bytes go on as they come, so another worker is leased only while none have been sent
      const made = await onWorker({ sub: u.sub }, undefined, w => upload(w, u.name, u.size, req, u.dir), false) as { dir?: string; title?: string } | null
      if (!made?.dir) throw new Error('AgentShot didn’t take the file.')
      lists.delete(u.sub) // a new project, or a new file in one: the list kept is out of date
      json(res, 200, { folder: basename(made.dir), ...(made.title ? { title: made.title } : {}) }, cors)
    } catch (e) {
      req.resume()
      json(res, e instanceof WorkerError && e.status === 413 ? 413 : 502, { error: (e as Error).message || 'The file didn’t arrive. Try again.' }, cors)
    }
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    const parsedUrl = new URL(req.url || '/', 'http://x')
    const path = parsedUrl.pathname
    // what came and how it went (never a token, a link or a file name)
    if (path !== '/healthz') {
      const at = Date.now(), shown = path.startsWith('/media/') ? '/media/…' : path.startsWith('/upload/') ? '/upload/…' : path
      res.on('finish', () => console.log(`${req.method} ${shown} ${res.statusCode} ${Date.now() - at}ms ${req.headers['user-agent']?.slice(0, 40) ?? ''}`))
    }
    try {
      if (path === '/healthz') return res.writeHead(200).end('ok')
      if (path === '/icon.png' || path === '/apple-touch-icon.png') {
        return res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400', 'access-control-allow-origin': '*' }).end(ICON_PNG)
      }
      if (path === '/favicon.ico') {
        return res.writeHead(200, { 'content-type': 'image/x-icon', 'cache-control': 'public, max-age=86400', 'access-control-allow-origin': '*' }).end(ICON_ICO)
      }
      if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp') {
        return json(res, 200, { resource, authorization_servers: [o.clerk.replace(/\/+$/, '')], bearer_methods_supported: ['header'], scopes_supported: ['openid', 'email', 'profile'], resource_name: 'AgentShot' }, { 'access-control-allow-origin': '*' })
      }
      if (path === '/mcp') return await mcp(req, res)
      if (path.startsWith('/media/')) return await file(req, res, path, parsedUrl.searchParams)
      if (path.startsWith('/upload/')) return await take(req, res, path)
      json(res, 404, { error: 'Not found.' })
    } catch (e) {
      console.error(e)
      if (!res.headersSent) json(res, 500, { error: 'AgentShot couldn’t answer. Try again in a moment.' })
    }
  }
}
