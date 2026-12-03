// AgentShot for Claude and ChatGPT on the web (remote-mcp): an MCP client as the chat is, Clerk and the account service
// as they answer, and a real bridge in cloud-worker mode leased to the person (its tools stand in for AgentShot's).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, request, type Server as HttpServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { MobileBridge } from '../src/main/mobile-bridge'
import { signWorkerToken } from '../account/src/index'
import { People } from '../remote-mcp/src/people'
import { remoteMcp } from '../remote-mcp/src/host'
import { APP_MIME, EDITOR_URI } from '../src/shared/editor-view'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c() })

async function setup(o: { projects?: number; firstLeaseUrls?: string[]; opening?: boolean; onLease?(n: number): void; light?(dir: string, rel: string): Promise<string> } = {}) {
  const leases: unknown[] = []
  const root = await mkdtemp(join(tmpdir(), 'remote-mcp-')); cleanups.push(() => rm(root, { recursive: true, force: true }))
  const projects = await Promise.all(Array.from({ length: o.projects ?? 2 }, async (_, i) => {
    const dir = join(root, `film-${i + 1}`)
    await mkdir(join(dir, 'media'), { recursive: true })
    await writeFile(join(dir, 'media', 'talk.mp4'), '0123456789')
    if (i === 0) await writeFile(join(dir, 'thumb.jpg'), Buffer.from([0xff, 0xd8, 0xff]))
    return { dir, title: `Film ${i + 1}`, openedAt: 100 + i, ...(i === 0 ? { thumb: join(dir, 'thumb.jpg') } : {}) }
  }))
  const invoke = vi.fn(async (method: string, args: unknown[]) => {
    if (method === 'project:recent') return [...projects].reverse() // newest first
    if (method === 'outside:tools') return [
      { name: 'projects', description: 'p', inputSchema: { type: 'object' } },
      { name: 'add_files', description: 'from this computer', inputSchema: { type: 'object' } },
      { name: 'open_editor', description: 'the editor', inputSchema: { type: 'object' }, _meta: { ui: { resourceUri: EDITOR_URI } } },
      { name: 'project_state', description: 's', inputSchema: { type: 'object' } },
    ]
    if (method === 'outside:guide') return { content: [{ type: 'text', text: `guide ${(args as string[]).join(' ')}` }] }
    if (method === 'outside:call') {
      const [dir, name] = args as [string, string]
      // the worker goes away in the middle of the work
      if (name === 'ffmpeg') { void bridge.stop(); return new Promise(() => {}) }
      if (name === 'open_editor') return { content: [{ type: 'text', text: 'open' }], structuredContent: { folder: 'x', media: 'agentshot-worker-media:/', project: { dir } } }
      if (name === 'export_video') {
        const expDir = join(dir, 'exports')
        await mkdir(expDir, { recursive: true })
        const mp4 = join(expDir, 'film.mp4'), srt = join(expDir, 'film.srt')
        await writeFile(mp4, 'FULL-MP4-BYTES')
        await writeFile(srt, '1\n00:00:00,000 --> 00:00:01,000\nHello\n')
        return { content: [{ type: 'text', text: `Exported ${mp4} and ${srt}.` }] }
      }
      return { content: [{ type: 'text', text: `${name} on ${dir}` }] }
    }
    return null
  })
  // the worker: a real bridge, leased to Maya
  // a file sent in becomes a project (or goes into one), as AgentShot imports it
  const importFile = vi.fn(async (file: string, into?: string) => {
    const dir = into ?? join(root, `film-${projects.length + 1}`)
    await mkdir(join(dir, 'media'), { recursive: true })
    await writeFile(join(dir, 'media', basename(file)), await readFile(file))
    if (!into) projects.push({ dir, title: basename(file) })
    return { dir, title: basename(file) }
  })
  // a stateless worker, as the cloud ones are: it serves Maya once her space is open on it (it restarts into it)
  const space = { open: o.opening ? undefined as string | undefined : 'user_maya' }
  const bridge: MobileBridge = new MobileBridge({ invoke, projects: () => projects, importFile, galleryFile: () => new Response(''), stateFile: join(root, 'bridge.json'), pool: true, ...(o.light ? { light: o.light } : {}), session: () => space.open, projectsRoot: () => root })
  cleanups.push(() => bridge.stop())
  const status = await bridge.start()
  const creds = bridge.workerCredentials() as { secret: string; fingerprint: string }
  const until = Date.now() + 60 * 60_000
  bridge.setLease({ userId: 'user_maya', until })
  // as if Maya made them (the bridge records that when a lessee creates a project)
  // Clerk and the account service
  const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), bearer = /^Bearer (.+)$/.exec(new Headers(init?.headers).get('authorization') || '')?.[1]
    if (u.endsWith('/oauth/userinfo') && bearer === 'while-clerk-is-down') return new Response('down', { status: 502 })
    if (u.endsWith('/oauth/userinfo')) return bearer === 'maya-token' ? Response.json({ sub: 'user_maya', email: 'maya@example.com' }) : new Response('', { status: 401 })
    if (u.endsWith('/v1/key')) return Response.json({ key: 'sk-maya', key_id: 'vk-maya' })
    if (u.endsWith('/v1/workers/lease')) {
      leases.push(JSON.parse(String(init?.body || '{}')))
      if (o.onLease) o.onLease(leases.length)
      return Response.json({ worker: { id: 'w1', urls: (leases.length === 1 && o.firstLeaseUrls) || status.addresses.slice(0, 1), fingerprint: creds.fingerprint, token: signWorkerToken(creds.secret, 'user_maya', true, until), expiresAt: until } })
    }
    return new Response('', { status: 404 })
  })
  const people = new People({ clerk: 'https://clerk.test', account: 'https://account.test', fetch: f as typeof fetch })
  const server: HttpServer = createServer(remoteMcp({ publicUrl: 'http://127.0.0.1:0', clerk: 'https://clerk.test', people, secret: 'link-secret', page: () => '<!doctype html><title>editor</title>' }))
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
  cleanups.push(() => new Promise(ok => server.close(ok)))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  // the public address is where the server is: build it again knowing its port
  server.removeAllListeners('request')
  server.on('request', remoteMcp({ publicUrl: base, clerk: 'https://clerk.test', people, secret: 'link-secret', page: () => '<!doctype html><title>editor</title>', retry: { totalMs: 5000, stepMs: 100 } }))
  const chat = async (token = 'maya-token') => {
    const client = new Client({ name: 'claude.ai', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
    cleanups.push(() => client.close())
    return client
  }
  /** Another copy of the server (as Kubernetes runs two), which has seen nobody sign in: same secret, nothing shared. */
  const anotherCopy = async () => {
    const copy = createServer(remoteMcp({ publicUrl: base, clerk: 'https://clerk.test', people: new People({ clerk: 'https://clerk.test', account: 'https://account.test', fetch: f as typeof fetch }), secret: 'link-secret', page: () => '' }))
    await new Promise<void>(ok => copy.listen(0, '127.0.0.1', ok))
    cleanups.push(() => new Promise(ok => copy.close(ok)))
    return `http://127.0.0.1:${(copy.address() as { port: number }).port}`
  }
  const asked = (path: string) => f.mock.calls.filter(c => String(c[0]).endsWith(path)).length
  return { base, chat, invoke, projects, importFile, anotherCopy, asked, space, bridge, leases, until }
}

const send = (url: string, method: string, body?: Buffer, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((ok, fail) => {
  const req = request(url, { method, headers: { ...(body ? { 'content-length': String(body.length) } : {}), ...headers } }, res => { let out = ''; res.on('data', c => { out += c }); res.on('end', () => ok({ status: res.statusCode!, body: out, headers: res.headers })) })
  req.on('error', fail); req.end(body)
})
const get = (url: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((ok, fail) => {
  const req = request(url, { headers }, res => { let body = ''; res.on('data', c => { body += c }); res.on('end', () => ok({ status: res.statusCode!, body, headers: res.headers })) })
  req.on('error', fail); req.end()
})

describe('AgentShot in a chat on the web', () => {
  it('says where to sign in (Clerk) to a chat that hasn’t, as MCP has it', async () => {
    const { base } = await setup()
    const r = await get(`${base}/mcp`)
    expect(r.status).toBe(401)
    expect(r.headers['www-authenticate']).toBe(`Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`)
    const meta = JSON.parse((await get(`${base}/.well-known/oauth-protected-resource/mcp`)).body)
    expect(meta).toMatchObject({ resource: `${base}/mcp`, authorization_servers: ['https://clerk.test'] })
    await expect(setup().then(s => s.chat('forged'))).rejects.toThrow()
  })

  it('offers AgentShot’s tools from the person’s worker, with add_video for files and not add_files', async () => {
    const { chat } = await setup()
    const names = (await (await chat()).listTools()).tools.map(t => t.name)
    expect(names).toEqual(['projects', 'open_editor', 'project_state', 'add_video', 'upload_start'])
  })

  it('lists their projects, newest first, and runs a tool on the newest or the one named', async () => {
    const { chat, invoke, projects } = await setup()
    const c = await chat()
    const listed = (await c.callTool({ name: 'projects', arguments: {} })) as { content: { text: string }[] }
    expect(listed.content[0].text).toMatch(/^film-2: "Film 2" \(used when no project is given\)\nfilm-1/)
    const newest = (await c.callTool({ name: 'project_state', arguments: {} })) as { content: { text: string }[] }
    expect(newest.content[0].text).toBe(`project_state on ${projects[1].dir}`)
    const named = (await c.callTool({ name: 'project_state', arguments: { project: 'Film 1' } })) as { content: { text: string }[] }
    expect(named.content[0].text).toBe(`project_state on ${projects[0].dir}`)
    expect(invoke).toHaveBeenCalledWith('outside:call', [projects[0].dir, 'project_state', {}])
    const nope = (await c.callTool({ name: 'project_state', arguments: { project: 'Nope' } })) as { isError: boolean; content: { text: string }[] }
    expect(nope.isError).toBe(true)
    expect(nope.content[0].text).toMatch(/No project is called "Nope"/)
  })

  it('says to bring a video in when there are no projects yet', async () => {
    const { chat } = await setup({ projects: 0 })
    const r = (await (await chat()).callTool({ name: 'project_state', arguments: {} })) as { isError: boolean; content: { text: string }[] }
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toMatch(/add_video/)
  })

  it('serves the editor page, allowed to load from here only', async () => {
    const { chat, base } = await setup()
    const read = await (await chat()).readResource({ uri: EDITOR_URI })
    const page = read.contents[0] as { mimeType: string; text: string; _meta: { ui: { csp: unknown } } }
    expect(page).toMatchObject({ mimeType: APP_MIME, text: '<!doctype html><title>editor</title>' })
    expect(page._meta.ui.csp).toEqual({ resourceDomains: [base], frameDomains: [base], connectDomains: [base] })
  })

  it('gives the editor signed links that play the project’s files from the worker, in ranges, and nothing else', async () => {
    const { chat, base } = await setup()
    const opened = (await (await chat()).callTool({ name: 'open_editor', arguments: {} })) as { structuredContent: { media: string } }
    const media = opened.structuredContent.media
    expect(media).toMatch(new RegExp(`^${base}/media/[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+/$`))
    expect(await get(`${media}media/talk.mp4`)).toMatchObject({ status: 200, body: '0123456789' })
    expect(await get(`${media}media/talk.mp4`, { range: 'bytes=2-4' })).toMatchObject({ status: 206, body: '234' })
    // another file outside the project, a changed link: nothing
    expect((await get(`${media}..%2F..%2Fetc%2Fpasswd`)).status).toBe(404)
    expect((await get(`${media.replace(/\.[^.]+\/$/, '.forged/')}media/talk.mp4`)).status).toBe(404)
  })
})

describe('more than one copy of the server', () => {
  it('plays a video link, and takes an upload, on a copy that didn’t make the link and never saw the sign-in', async () => {
    const { chat, base, anotherCopy, importFile } = await setup()
    const c = await chat()
    const media = ((await c.callTool({ name: 'open_editor', arguments: {} })) as { structuredContent: { media: string } }).structuredContent.media
    const other = await anotherCopy()
    expect(await get(`${media.replace(base, other)}media/talk.mp4`, { range: 'bytes=2-4' })).toMatchObject({ status: 206, body: '234' })
    const { url } = ((await c.callTool({ name: 'upload_start', arguments: { name: 'b-roll.mp4', size: 5 } })) as { structuredContent: { url: string } }).structuredContent
    expect((await send(url.replace(base, other), 'PUT', Buffer.from('hello'))).status).toBe(200)
    expect(importFile).toHaveBeenCalledTimes(1)
    // the key that rides in the link is sealed: it isn't in the address
    expect(Buffer.from(media.split('/media/')[1].split('.')[0], 'base64url').toString()).not.toContain('sk-maya')
  })
})

describe('when something behind it is in trouble', () => {
  it('doesn’t tell the chat to sign in again while Clerk can’t be asked', async () => {
    const { base } = await setup()
    const r = await send(`${base}/mcp`, 'POST', Buffer.from('{}'), { authorization: 'Bearer while-clerk-is-down', 'content-type': 'application/json' })
    expect(r.status).toBe(503)
    expect(r.headers['www-authenticate']).toBeUndefined()
    expect(r.headers['retry-after']).toBe('5')
  })

  it('leases again when the worker held can’t be reached: nothing was sent, so nothing runs twice', async () => {
    const { chat, invoke, asked } = await setup({ firstLeaseUrls: ['https://127.0.0.1:1'] })
    const r = (await (await chat()).callTool({ name: 'project_state', arguments: {} })) as { isError?: boolean }
    expect(r.isError).toBeFalsy()
    expect(asked('/v1/workers/lease')).toBe(2)
    expect(invoke.mock.calls.filter(c => c[0] === 'outside:call')).toHaveLength(1)
  })

  it('never runs a tool a second time when the worker went away in the middle of it', async () => {
    const { chat, invoke, asked } = await setup()
    const r = (await (await chat()).callTool({ name: 'ffmpeg', arguments: { args: ['-i', 'a.mp4', 'b.mp4'] } })) as { isError: boolean; content: { text: string }[] }
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toMatch(/stopped answering/)
    expect(invoke.mock.calls.filter(c => c[0] === 'outside:call')).toHaveLength(1)
    expect(asked('/v1/workers/lease')).toBe(1) // and no new worker was taken to try it on
  })
})

describe('bringing a video in from the editor page', () => {
  type Started = { isError?: boolean; content: { text: string }[]; structuredContent: { url: string } }

  it('gives the page a link to send one file to, which becomes a new project of theirs', async () => {
    const { chat, projects } = await setup({ projects: 1 })
    const c = await chat()
    const started = await c.callTool({ name: 'upload_start', arguments: { name: 'talk.mov', size: 5 } }) as Started
    expect(started.isError).toBeFalsy()
    const sent = await send(started.structuredContent.url, 'PUT', Buffer.from('hello'), { 'content-type': 'video/quicktime', origin: 'https://abc.claudemcpcontent.com' })
    expect(sent.status).toBe(200)
    expect(sent.headers['access-control-allow-origin']).toBe('*')
    expect(JSON.parse(sent.body)).toEqual({ folder: 'film-2', title: 'talk.mov' })
    expect(await readFile(join(projects[1].dir, 'media', 'talk.mov'), 'utf8')).toBe('hello')
    // it's theirs: the tools see it, newest first
    const listed = await c.callTool({ name: 'projects', arguments: {} }) as { content: { text: string }[] }
    expect(listed.content[0].text).toMatch(/^film-2/)
  })

  it('sends a file into the project named', async () => {
    const { chat, projects, importFile } = await setup({ projects: 1 })
    const started = await (await chat()).callTool({ name: 'upload_start', arguments: { name: 'song.mp3', size: 3, project: 'film-1' } }) as Started
    expect((await send(started.structuredContent.url, 'PUT', Buffer.from('abc'))).status).toBe(200)
    expect(importFile).toHaveBeenCalledWith(expect.stringMatching(/song\.mp3$/), projects[0].dir)
  })

  it('lets the chat’s frame ask first (CORS), and takes nothing else: another size, a changed link, a bad name', async () => {
    const { chat, base } = await setup({ projects: 1 })
    const c = await chat()
    const started = await c.callTool({ name: 'upload_start', arguments: { name: 'talk.mov', size: 5 } }) as Started
    const pre = await send(started.structuredContent.url, 'OPTIONS', undefined, { origin: 'https://abc.claudemcpcontent.com', 'access-control-request-method': 'PUT' })
    expect(pre.status).toBe(204)
    expect(pre.headers['access-control-allow-methods']).toMatch(/PUT/)
    expect((await send(started.structuredContent.url, 'PUT', Buffer.from('hello world'))).status).toBe(400)
    expect((await send(`${base}/upload/forged.link`, 'PUT', Buffer.from('hello'))).status).toBe(404)
    for (const name of ['../x.mp4', '.hidden', 'a:b.mp4', '']) {
      const r = await c.callTool({ name: 'upload_start', arguments: { name, size: 5 } }) as Started
      expect(r.isError, name).toBe(true)
    }
    const big = await c.callTool({ name: 'upload_start', arguments: { name: 'x.mp4', size: 5 * 1024 ** 3 } }) as Started
    expect(big.isError).toBe(true)
  })

  it('opens the editor on a start screen when there are no projects yet, and says the page can upload', async () => {
    const { chat } = await setup({ projects: 0 })
    const c = await chat()
    const opened = await c.callTool({ name: 'open_editor', arguments: {} }) as { isError?: boolean; structuredContent: { start?: boolean; upload?: boolean } }
    expect(opened.isError).toBeFalsy()
    expect(opened.structuredContent).toMatchObject({ start: true, upload: true })
  })

  it('tells an opened editor it can upload', async () => {
    const { chat } = await setup({ projects: 1 })
    const opened = await (await chat()).callTool({ name: 'open_editor', arguments: {} }) as { structuredContent: { upload?: boolean } }
    expect(opened.structuredContent.upload).toBe(true)
  })
})

describe('a cloud worker restarting into the person’s space', () => {
  it('is waited for (it says it is opening their space), then answers, without leasing another', async () => {
    const { chat, space, leases } = await setup({ opening: true })
    const c = await chat()
    setTimeout(() => { space.open = 'user_maya' }, 600)
    const listed = await c.callTool({ name: 'projects', arguments: {} }) as { isError?: boolean; content: { text: string }[] }
    expect(listed.isError).toBeFalsy()
    expect(listed.content[0].text).toMatch(/^film-2/)
    expect(leases).toHaveLength(1)
  })

  it('says so, in a while, when it never opens', async () => {
    const { chat } = await setup({ opening: true })
    const at = Date.now()
    const r = await (await chat()).callTool({ name: 'projects', arguments: {} }) as { isError?: boolean; content: { text: string }[] }
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toMatch(/Opening your space/)
    expect(Date.now() - at).toBeLessThan(15_000)
  })

  it('leases again, asking for the same worker, only when the lease is no longer theirs', async () => {
    let bridgeRef: MobileBridge | undefined
    const s = await setup({ onLease: n => { if (n === 2) bridgeRef!.setLease({ userId: 'user_maya', until: Date.now() + 60 * 60_000 }) } })
    bridgeRef = s.bridge
    const c = await s.chat()
    expect((await c.callTool({ name: 'projects', arguments: {} }) as { isError?: boolean }).isError).toBeFalsy()
    s.bridge.setLease({ userId: 'user_sam', until: s.until }) // the lease moved on
    const again = await c.callTool({ name: 'projects', arguments: {} }) as { isError?: boolean }
    expect(again.isError).toBeFalsy()
    expect(s.leases).toEqual([{}, { workerId: 'w1' }])
  })

  it('recovers when the cached lease expired and the worker must refresh its lease via heartbeat on re-lease', async () => {
    let leasedTo: string | undefined = 'user_maya'
    let leaseSeq = 0
    const root = await mkdtemp(join(tmpdir(), 'remote-mcp-expire-')); cleanups.push(() => rm(root, { recursive: true, force: true }))
    const dir = join(root, 'film-1')
    await mkdir(join(dir, 'media'), { recursive: true })
    const projects = [{ dir, title: 'Film 1' }]
    const bridge: MobileBridge = new MobileBridge({
      invoke: async (m, a) => {
        if (m === 'project:recent') return projects
        if (m === 'outside:call' && a[1] === 'open_editor') return { content: [{ type: 'text', text: 'open' }], structuredContent: { folder: 'film-1', media: 'agentshot-worker-media:/', project: { dir } } }
        return null
      },
      projects: () => projects,
      importFile: async () => null,
      galleryFile: () => new Response(''),
      pool: true,
      session: () => 'user_maya',
      projectsRoot: () => root,
      refreshLease: async () => { bridge.setLease(leasedTo ? { userId: leasedTo, until: Date.now() + 60_000 } : undefined) },
    })
    cleanups.push(() => bridge.stop())
    const status = await bridge.start()
    const creds = bridge.workerCredentials() as { secret: string; fingerprint: string }
    bridge.setLease({ userId: 'user_maya', until: Date.now() + 60_000 })
    const f = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u.endsWith('/oauth/userinfo')) return Response.json({ sub: 'user_maya', email: 'maya@example.com' })
      if (u.endsWith('/v1/key')) return Response.json({ key: 'sk-maya', key_id: 'vk-maya' })
      if (u.endsWith('/v1/workers/lease')) {
        leaseSeq++
        leasedTo = 'user_maya'
        const exp = Date.now() + 24 * 60 * 60_000 + leaseSeq * 1000
        return Response.json({ worker: { id: 'w1', urls: status.addresses.slice(0, 1), fingerprint: creds.fingerprint, token: signWorkerToken(creds.secret, 'user_maya', true, exp), expiresAt: exp } })
      }
      return new Response('', { status: 404 })
    })
    const people = new People({ clerk: 'https://clerk.test', account: 'https://account.test', fetch: f as typeof fetch })
    const server: HttpServer = createServer(remoteMcp({ publicUrl: 'http://127.0.0.1:0', clerk: 'https://clerk.test', people, secret: 'link-secret', page: () => '<!doctype html>', retry: { totalMs: 5000, stepMs: 100 } }))
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
    cleanups.push(() => new Promise(ok => server.close(ok)))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const client = new Client({ name: 'claude.ai', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: 'Bearer maya-token' } } }))
    cleanups.push(() => client.close())
    // initial call populates cached lease in remote-mcp
    expect((await client.callTool({ name: 'open_editor', arguments: {} }) as { isError?: boolean }).isError).toBeFalsy()
    // lease expires on both account and worker while remote-mcp still caches w1
    leasedTo = undefined
    bridge.setLease(undefined)
    // next call hits 401 -> remote-mcp re-leases w1 (getting a new token) -> worker refreshes lease immediately -> succeeds
    const res = await client.callTool({ name: 'open_editor', arguments: {} }) as { isError?: boolean; content: { text: string }[] }
    expect(res.isError).toBeFalsy()
    expect(res.content[0].text).toBe('open')
    expect(leaseSeq).toBe(2)
  })
})

describe('asking the worker less', () => {
  it('asks for the project list once for calls close together, not before every call', async () => {
    const { chat, invoke } = await setup()
    const c = await chat()
    for (let i = 0; i < 4; i++) await c.callTool({ name: 'project_state', arguments: {} })
    expect(invoke.mock.calls.filter(([m]) => m === 'project:recent')).toHaveLength(1)
  })

  it('still finds a project made a moment ago, here or by the other copy of the server', async () => {
    const { chat, projects } = await setup({ projects: 1 })
    const c = await chat()
    await c.callTool({ name: 'projects', arguments: {} })
    // made since the list was asked for (an upload, here or through the other copy of the server)
    const started = await c.callTool({ name: 'upload_start', arguments: { name: 'new.mp4', size: 3 } }) as { structuredContent: { url: string } }
    expect((await send(started.structuredContent.url, 'PUT', Buffer.from('abc'))).status).toBe(200)
    const named = await c.callTool({ name: 'project_state', arguments: { project: 'film-2' } }) as { isError?: boolean; content: { text: string }[] }
    expect(named.isError).toBeFalsy()
    expect(named.content[0].text).toBe(`project_state on ${projects[1].dir}`)
  })
})

describe('AgentShot’s guides from the web', () => {
  it('reads a guide with no project at all, and says in its instructions to read the one that fits', async () => {
    const { chat, invoke } = await setup({ projects: 0 })
    const c = await chat()
    const r = await c.callTool({ name: 'read_guide', arguments: { name: 'short-form', file: 'references/captions.md' } }) as { isError?: boolean; content: { text: string }[] }
    expect(r.isError).toBeFalsy()
    expect(r.content[0].text).toBe('guide short-form references/captions.md')
    expect(invoke).toHaveBeenCalledWith('outside:guide', ['short-form', 'references/captions.md'])
    expect(c.getInstructions()).toMatch(/read_guide/)
  })
})

describe('the tools, at once', () => {
  it('come from what the server ships, with no worker leased or even reachable', async () => {
    const shipped = [{ name: 'projects', inputSchema: { type: 'object' } }, { name: 'add_files', inputSchema: { type: 'object' } }, { name: 'read_guide', inputSchema: { type: 'object' } }]
    const f = vi.fn(async (url: string | URL | Request) => String(url).endsWith('/oauth/userinfo') ? Response.json({ sub: 'user_maya' }) : new Response('down', { status: 503 }))
    const people = new People({ clerk: 'https://clerk.test', account: 'https://account.test', fetch: f as typeof fetch })
    const server = createServer(remoteMcp({ publicUrl: 'http://127.0.0.1', clerk: 'https://clerk.test', people, secret: 's', page: () => '', tools: shipped }))
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
    cleanups.push(() => new Promise(ok => server.close(ok)))
    const client = new Client({ name: 'claude.ai', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`), { requestInit: { headers: { authorization: 'Bearer t' } } }))
    cleanups.push(() => client.close())
    const at = Date.now()
    expect((await client.listTools()).tools.map(t => t.name)).toEqual(['projects', 'read_guide', 'add_video', 'upload_start'])
    expect(Date.now() - at).toBeLessThan(1000)
    expect(f.mock.calls.some(([u]) => String(u).includes('/v1/'))).toBe(false) // no key, no lease
  })

  it('asked of a worker (no list shipped), are kept per person: one person’s own guides are nobody else’s', async () => {
    const { chat, invoke } = await setup()
    const c = await chat()
    await c.listTools(); await c.listTools()
    expect(invoke.mock.calls.filter(([m]) => m === 'outside:tools')).toHaveLength(1)
  })
})

describe('the editor’s projects, from the web', () => {
  it('lists the person’s own projects, newest first, with a link to each one’s picture, and says a new one can be made', async () => {
    const { chat, base } = await setup()
    const r = await (await chat()).callTool({ name: 'editor_projects', arguments: {} }) as { structuredContent: { projects: { folder: string; title: string; thumb?: string }[]; newProject: boolean } }
    expect(r.structuredContent.newProject).toBe(true)
    expect(r.structuredContent.projects.map(p => [p.folder, p.title])).toEqual([['film-2', 'Film 2'], ['film-1', 'Film 1']])
    const thumb = r.structuredContent.projects[1].thumb!
    expect(thumb).toMatch(new RegExp(`^${base}/media/[^/]+/thumb\\.jpg$`))
    expect((await get(thumb)).status).toBe(200)
    expect(r.structuredContent.projects[0].thumb).toBeUndefined()
  })
})

describe('the editor’s projects from the web, and attachments', () => {
  it('never asks a worker for the project list (its list would be everyone’s), and switches the editor to the one named', async () => {
    const { chat, invoke, projects } = await setup()
    const c = await chat()
    await c.callTool({ name: 'editor_projects', arguments: {} })
    expect(invoke.mock.calls.some(([m, a]) => m === 'outside:call' && (a as unknown[])[1] === 'editor_projects')).toBe(false)
    // switching: the editor asks for the older one by its folder
    const view = await c.callTool({ name: 'editor_view', arguments: { project: 'film-1' } }) as { isError?: boolean }
    expect(view.isError).toBeFalsy()
    expect(invoke).toHaveBeenCalledWith('outside:call', [projects[0].dir, 'editor_view', {}])
  })

  it('tells the chat’s model that an attached file goes in through the editor, not add_video', async () => {
    const { chat } = await setup()
    const c = await chat()
    expect(c.getInstructions()).toMatch(/attached in this chat can't be passed to these tools\. Open the editor \(open_editor\)/)
    const add = (await c.listTools()).tools.find(t => t.name === 'add_video')!
    expect(add.description).toMatch(/attached in the chat with no link to it can't come this way: open_editor/)
  })
})

describe('switching in the editor, from the web', () => {
  it('opens the project switched to on the worker, so it is their newest and calls naming none get it', async () => {
    const { chat, invoke, projects } = await setup()
    const c = await chat()
    await c.callTool({ name: 'editor_view', arguments: { project: 'film-1' } }) // the page looking again: not a switch
    expect(invoke.mock.calls.some(([m]) => m === 'project:open')).toBe(false)
    await c.callTool({ name: 'editor_view', arguments: { project: 'film-1', open: true } }) // the older one
    expect(invoke).toHaveBeenCalledWith('project:open', [projects[0].dir])
    invoke.mockClear()
    await c.callTool({ name: 'editor_view', arguments: { project: 'film-2', open: true } }) // already the newest: nothing to open
    expect(invoke.mock.calls.some(([m]) => m === 'project:open')).toBe(false)
  })
})

describe('playing in the chat', () => {
  it('plays a video’s light copy from the worker (the file itself comes at about its own rate, and stutters); a picture as it is', async () => {
    const light = vi.fn(async (dir: string, rel: string) => { const f = join(dir, `${rel}.light.mp4`); await writeFile(f, 'small'); return f })
    const { chat } = await setup({ light })
    const media = ((await (await chat()).callTool({ name: 'open_editor', arguments: {} })) as { structuredContent: { media: string } }).structuredContent.media
    expect(await get(`${media}media/talk.mp4`)).toMatchObject({ status: 200, body: 'small' })
    expect(await get(`${media}media/talk.mp4`, { range: 'bytes=1-2' })).toMatchObject({ status: 206, body: 'ma' })
    expect(light).toHaveBeenCalledWith(expect.stringContaining('film-'), 'media/talk.mp4')
    light.mockClear()
    expect((await get(`${media}thumb.jpg`)).status).not.toBe(404)
    expect(light).not.toHaveBeenCalled()
  })

  it('serves the current logo at /icon.png and /favicon.ico and advertises it with the AI video editor title', async () => {
    const { base, chat } = await setup()
    const png = await get(`${base}/icon.png`)
    expect(png.status).toBe(200)
    expect(png.headers['content-type']).toBe('image/png')
    expect(png.body.startsWith('\uFFFD') || png.body.includes('PNG')).toBe(true)
    const ico = await get(`${base}/favicon.ico`)
    expect(ico.status).toBe(200)
    expect(ico.headers['content-type']).toBe('image/x-icon')
    const c = await chat()
    expect(c.getServerVersion()).toMatchObject({ name: 'agentshot', title: 'AgentShot', icons: [{ src: `${base}/icon.png`, mimeType: 'image/png' }] })
    const { resources } = await c.listResources()
    expect(resources[0]).toMatchObject({ uri: EDITOR_URI, title: 'AI video editor', icons: [{ src: `${base}/icon.png`, mimeType: 'image/png' }] })
  })

  it('serves full original files with Content-Disposition on ?download=1 and appends download links to export_video', async () => {
    const light = vi.fn(async (dir: string, rel: string) => { const f = join(dir, `${rel}.light.mp4`); await writeFile(f, 'small'); return f })
    const { chat, base } = await setup({ light })
    const c = await chat()
    const media = ((await c.callTool({ name: 'open_editor', arguments: {} })) as { structuredContent: { media: string } }).structuredContent.media
    // download=1 bypasses the light copy and sets Content-Disposition: attachment
    const dl = await get(`${media}media/talk.mp4?download=1`)
    expect(dl).toMatchObject({ status: 200, body: '0123456789' })
    expect(dl.headers['content-disposition']).toBe('attachment; filename="talk.mp4"')
    expect(light).not.toHaveBeenCalled()
    // export_video includes clickable download links for both the mp4 and .srt
    const exported = (await c.callTool({ name: 'export_video', arguments: { preset: 'original', captions: 'srt' } })) as { isError?: boolean; content: { text: string }[] }
    expect(exported.isError).toBeFalsy()
    const out = exported.content[0].text
    const mp4Url = new RegExp(`\\[Download film\\.mp4\\]\\((${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/media/[^)]+\\?download=1)\\)`).exec(out)?.[1]
    const srtUrl = new RegExp(`\\[Download film\\.srt\\]\\((${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/media/[^)]+\\?download=1)\\)`).exec(out)?.[1]
    expect(mp4Url).toBeTruthy()
    expect(srtUrl).toBeTruthy()
    expect(await get(mp4Url!)).toMatchObject({ status: 200, body: 'FULL-MP4-BYTES' })
    expect(await get(srtUrl!)).toMatchObject({ status: 200, body: '1\n00:00:00,000 --> 00:00:01,000\nHello\n' })
  })
})
