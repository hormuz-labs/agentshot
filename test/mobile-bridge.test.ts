import { afterEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:https'
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { isTailscale, MobileBridge, reachableIps } from '../src/main/mobile-bridge'
import { mobileArgs, projectArgument } from '../src/main/mobile-contract'
import { WorkerClient } from '../src/main/worker-client'
import { signWorkerToken } from '../account/src/index'
import { SpaceError } from '../src/main/user-space'
import { MAX_MEDIA_BLOCK } from '../src/main/mobile-media'
vi.mock('node:fs/promises', async (original) => ({ ...await original<typeof import('node:fs/promises')>() }))
const bridges: MobileBridge[] = []
const folders: string[] = []
afterEach(async () => { await Promise.all(bridges.splice(0).map(b => b.stop())); await Promise.all(folders.splice(0).map(d => rm(d, { recursive: true, force: true }))) })

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'agentshot-bridge-test-')); folders.push(dir)
  await writeFile(join(dir, 'film.mp4'), '0123456789')
  const invoke = vi.fn(async (method: string, args: unknown[]) => ({ method, args }))
  const importFile = vi.fn(async (file: string) => ({ name: basename(file), content: await readFile(file, 'utf8') }))
  const light = vi.fn(async (d: string, rel: string) => { const f = join(d, `${rel}.light.mp4`); await writeFile(f, 'light'); return f })
  const bridge = new MobileBridge({ invoke, projects: () => [{ dir }], importFile, galleryFile: () => new Response('gallery'), light }); bridges.push(bridge)
  const status = await bridge.start()
  const base = status.addresses[0] || ''
  expect(base).toMatch(/^https:/)
  const port = new URL(base).port
  const call = (path: string, options: { body?: unknown; raw?: string; token?: string; headers?: Record<string, string>; method?: string } = {}) => new Promise<{ status: number; body: string; headers: import('node:http').IncomingHttpHeaders }>((ok, fail) => {
    const data = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body))
    const req = request(`https://127.0.0.1:${port}${path}`, { rejectUnauthorized: false, method: options.method || (data === undefined ? 'GET' : 'POST'), headers: { ...(data === undefined ? {} : { 'content-length': String(Buffer.byteLength(data)) }), ...(options.token ? { authorization: `Bearer ${options.token}` } : {}), ...options.headers } }, res => {
      const chunks: Buffer[] = []; res.on('data', part => chunks.push(part)); res.on('end', () => ok({ status: res.statusCode!, body: Buffer.concat(chunks).toString(), headers: res.headers })); res.on('error', fail)
    }); req.on('error', fail); req.end(data)
  })
  const pair = await call('/pair', { body: { code: status.code, name: 'Test phone' } })
  expect(pair.status).toBe(200)
  const token = JSON.parse(pair.body).token as string
  return { dir, bridge, status, call, token, invoke, importFile, port, light }
}

describe('mobile TLS bridge', () => {
  it('serves a video’s light copy when asked (a chat playing it far away), the file itself otherwise', async () => {
    const f = await fixture()
    await writeFile(join(f.dir, 'still.jpg'), 'jpeg')
    const q = (file: string, light?: boolean) => `/media?${new URLSearchParams({ project: f.dir, file, ...(light ? { light: '1' } : {}) })}`
    expect((await f.call(q('film.mp4'), { token: f.token })).body).toBe('0123456789')
    expect((await f.call(q('film.mp4', true), { token: f.token })).body).toBe('light')
    expect(f.light).toHaveBeenCalledWith(f.dir, 'film.mp4')
    expect((await f.call(q('still.jpg', true), { token: f.token })).body).toBe('jpeg')
    expect(f.light).toHaveBeenCalledTimes(1)
  })

  it('caps verified blocks and detects writes during a block read', async () => {
    const f = await fixture(), file = join(f.dir, 'film.mp4')
    await writeFile(file, Buffer.alloc(MAX_MEDIA_BLOCK + 1, 65))
    const path = `/media?${new URLSearchParams({ project: f.dir, file: 'film.mp4' })}`
    const head = await f.call(path, { token: f.token, method: 'HEAD' })
    const headers = { 'if-match': head.headers.etag as string, 'x-agentshot-range-cache': '1' }
    for (const range of [`bytes=0-${MAX_MEDIA_BLOCK}`, 'bytes=0-', 'bytes=-4']) {
      expect((await f.call(path, { token: f.token, headers: { ...headers, range } })).status).toBe(400)
    }
    const max = await f.call(path, { token: f.token, headers: { ...headers, range: `bytes=0-${MAX_MEDIA_BLOCK - 1}` } })
    expect(max.status).toBe(206); expect(max.body.length).toBe(MAX_MEDIA_BLOCK)
    const handle = await open(file, 'r'), read = handle.read.bind(handle)
    const reading = vi.spyOn(handle, 'read').mockImplementation(async (...args: Parameters<typeof read>) => {
      const result = await read(...args)
      await writeFile(file, Buffer.alloc(MAX_MEDIA_BLOCK + 1, 66))
      return result
    })
    const opening = vi.spyOn(fs, 'open').mockResolvedValueOnce(handle)
    try {
      const changed = await f.call(path, { token: f.token, headers: { ...headers, range: 'bytes=0-1023' } })
      expect(changed.status).toBe(412); expect(changed.body).toBe('')
    } finally { reading.mockRestore(); opening.mockRestore(); await handle.close() }
  })
  it('does not follow a replaced path in the middle of a verified read', async () => {
    const f = await fixture(), file = join(f.dir, 'film.mp4'), replacement = join(f.dir, 'new.mp4')
    const path = `/media?${new URLSearchParams({ project: f.dir, file: 'film.mp4' })}`
    const head = await f.call(path, { token: f.token, method: 'HEAD' })
    await writeFile(replacement, 'ABCDEFGHIJ')
    let replacementBlocked = false
    const handle = await open(file, 'r'), read = handle.read.bind(handle)
    const reading = vi.spyOn(handle, 'read').mockImplementation(async (...args: Parameters<typeof read>) => {
      const result = await read(...args)
      try { await rename(replacement, file) }
      catch (e) {
        // Windows can refuse replacing an open file. Still verify that the pinned
        // handle returns its original bytes, and exercise replacement after close.
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code || '')) throw e
        replacementBlocked = true
      }
      return result
    })
    const opening = vi.spyOn(fs, 'open').mockResolvedValueOnce(handle)
    try {
      const result = await f.call(path, { token: f.token, headers: {
        'if-match': head.headers.etag as string, 'x-agentshot-range-cache': '1', range: 'bytes=0-9',
      } })
      // Removing the inode's directory entry may change ctime: either the old bytes or a conservative rejection.
      expect([206, 412]).toContain(result.status)
      expect(result.body).toBe(result.status === 206 ? '0123456789' : '')
    } finally { reading.mockRestore(); opening.mockRestore(); await handle.close() }
    if (replacementBlocked) {
      await rename(replacement, file)
      const stale = await f.call(path, { token: f.token, headers: {
        'if-match': head.headers.etag as string, 'x-agentshot-range-cache': '1', range: 'bytes=0-9',
      } })
      expect(stale.status).toBe(412); expect(stale.body).toBe('')
    }
  })
  it('reports the Headscale mesh IP apart from Tailscale and the port it bound', async () => {
    let mesh: string | undefined = '100.64.0.9'
    const bridge = new MobileBridge({ invoke: async () => null, projects: () => [], importFile: async () => null, galleryFile: () => new Response(''), meshIp: () => mesh }, () => ['192.168.1.4', '100.64.0.9']); bridges.push(bridge)
    expect(bridge.listenPort()).toBeUndefined()
    const st = await bridge.start()
    expect(st.mesh).toBe('100.64.0.9')
    expect(st.tailscale).toBeUndefined()
    expect(st.addresses).toContain('https://100.64.0.9:47821')
    mesh = undefined
    expect(bridge.status().tailscale).toBe('100.64.0.9')
    await bridge.stop()
    expect(bridge.listenPort()).toBeUndefined()
  })
  it('requires a one-use pairing code and authenticates every route', async () => {
    const f = await fixture()
    expect(f.status.fingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect((await f.call('/pair', { body: { code: f.status.code } })).status).toBe(401)
    expect((await f.call('/rpc', { body: { method: 'project:recent', args: [] } })).status).toBe(401)
    expect((await f.call('/media?project=x&file=x')).status).toBe(401)
    expect((await f.call('/events')).status).toBe(401)
    expect((await f.call('/rpc', { token: f.token, body: { method: 'project:recent', args: [] } })).status).toBe(200)
    expect((await f.call('/rpc', { token: f.token, headers: { origin: 'https://evil.test' }, body: { method: 'project:recent', args: [] } })).status).toBe(403)
    f.bridge.revoke(f.bridge.status().devices[0].id)
    expect((await f.call('/rpc', { token: f.token, body: { method: 'project:recent', args: [] } })).status).toBe(401)
  })
  it('lets a phone unpair itself, and only itself', async () => {
    const f = await fixture()
    expect((await f.call('/unpair', { method: 'POST' })).status).toBe(401)
    await f.bridge.start() // a second phone pairs with a fresh code
    const other = JSON.parse((await f.call('/pair', { body: { code: f.bridge.status().code, name: 'Other phone' } })).body).token as string
    expect(f.bridge.status().devices.map(d => d.name)).toEqual(['Test phone', 'Other phone'])
    expect((await f.call('/unpair', { token: f.token, method: 'POST' })).status).toBe(200)
    expect(f.bridge.status().devices.map(d => d.name)).toEqual(['Other phone'])
    expect((await f.call('/rpc', { token: f.token, body: { method: 'project:recent', args: [] } })).status).toBe(401)
    expect((await f.call('/rpc', { token: other, body: { method: 'project:recent', args: [] } })).status).toBe(200)
  })
  it('tells the phone when the computer has no AI set up yet, instead of a generic failure', async () => {
    const f = await fixture()
    f.invoke.mockRejectedValueOnce(Object.assign(new Error('Add an API key first (Settings → Keys).'), { code: 'needs-key' }))
    const r = await f.call('/rpc', { token: f.token, body: { method: 'agent:send', args: [f.dir, { text: 'hi' }] } })
    expect(r.status).toBe(409)
    expect(JSON.parse(r.body)).toEqual({ error: 'AgentShot on your computer has no AI to edit with yet.', code: 'needs-key' })
    f.invoke.mockRejectedValueOnce(new Error('something internal'))
    // anything else: in plain words, with what to try, never the raw error
    expect(JSON.parse((await f.call('/rpc', { token: f.token, body: { method: 'project:recent', args: [] } })).body)).toEqual({ error: 'Something went wrong on the computer. Try again; if it keeps happening, restart AgentShot there.' })
  })
  it('lists phones signed in to the same account (account tokens), by the name they give', async () => {
    const f = await fixture()
    expect(f.bridge.status().signedIn).toEqual([])
    const lease = signWorkerToken(f.bridge.workerCredentials().secret, 'user_1', false, Date.now() + 60_000)
    expect((await f.call('/hello', { token: lease, headers: { 'x-agentshot-device': 'Android phone' } })).status).toBe(200)
    expect(f.bridge.status().signedIn.map(d => d.name)).toEqual(['Android phone'])
    // a paired phone (a pairing, not an account token) is not one of them
    await f.call('/hello', { token: f.token, headers: { 'x-agentshot-device': 'Paired phone' } })
    expect(f.bridge.status().signedIn.map(d => d.name)).toEqual(['Android phone'])
  })
  it('lists a signed-in phone once when its account token is renewed', async () => {
    const f = await fixture()
    const { secret } = f.bridge.workerCredentials()
    const lease = (until: number) => signWorkerToken(secret, 'user_1', false, until)
    // by its install id: the same phone with a new token, and a second phone of the same model
    const first = lease(Date.now() + 60_000), renewed = lease(Date.now() + 120_000)
    expect(first).not.toBe(renewed)
    const phone = { 'x-agentshot-device': 'Google Pixel 9', 'x-agentshot-install': 'install_aaaaaaaa' }
    expect((await f.call('/hello', { token: first, headers: phone })).status).toBe(200)
    expect((await f.call('/hello', { token: renewed, headers: phone })).status).toBe(200)
    expect(f.bridge.status().signedIn.map(d => d.name)).toEqual(['Google Pixel 9'])
    await f.call('/hello', { token: renewed, headers: { ...phone, 'x-agentshot-install': 'install_bbbbbbbb' } })
    expect(f.bridge.status().signedIn.map(d => d.name)).toEqual(['Google Pixel 9', 'Google Pixel 9'])
    // an older app that sends only its name: one entry per name
    const g = await fixture()
    const old = (until: number) => signWorkerToken(g.bridge.workerCredentials().secret, 'user_1', false, until)
    await g.call('/hello', { token: old(Date.now() + 60_000), headers: { 'x-agentshot-device': 'Android phone' } })
    await g.call('/hello', { token: old(Date.now() + 120_000), headers: { 'x-agentshot-device': 'Android phone' } })
    expect(g.bridge.status().signedIn.map(d => d.name)).toEqual(['Android phone'])
  })
  it('denies unknown projects, arbitrary IPC, traversal and symlink escapes', async () => {
    const f = await fixture()
    expect((await f.call('/rpc', { token: f.token, body: { method: 'project:open', args: ['/etc'] } })).status).toBe(403)
    expect((await f.call('/rpc', { token: f.token, body: { method: 'project:import', args: [f.dir, '/etc/passwd'] } })).status).toBe(400)
    expect((await f.call('/rpc', { token: f.token, body: { method: 'transcript:get', args: [f.dir, '../../etc/passwd', true] } })).status).toBe(400)
    await symlink('/etc/passwd', join(f.dir, 'escape.txt'))
    for (const file of ['../secret', 'escape.txt', '.hidden']) {
      expect((await f.call(`/media?${new URLSearchParams({ project: f.dir, file })}`, { token: f.token })).status).toBe(400)
    }
    expect(f.invoke).not.toHaveBeenCalled()
  })
  it('streams media with ranges and uploads bytes through the import adapter', async () => {
    const f = await fixture(); const path = `/media?${new URLSearchParams({ project: f.dir, file: 'film.mp4' })}`
    const range = await f.call(path, { token: f.token, headers: { range: 'bytes=2-5' } })
    expect(range.status).toBe(206); expect(range.body).toBe('2345'); expect(range.headers['content-range']).toBe('bytes 2-5/10')
    expect((await f.call(path, { token: f.token, headers: { range: 'bytes=-3' } })).body).toBe('789')
    expect((await f.call(path, { token: f.token, headers: { range: 'bytes=20-' } })).status).toBe(416)
    // a film the phone kept: the same version answers 304 (nothing sent), a changed one comes in full
    const tag = range.headers.etag as string
    expect(tag).toMatch(/^"[a-f0-9]{64}"$/)
    const same = await f.call(path, { token: f.token, headers: { 'if-none-match': tag } })
    expect(same.status).toBe(304); expect(same.body).toBe('')
    expect((await f.call(path, { token: f.token, method: 'HEAD', headers: { 'if-none-match': tag } })).status).toBe(304)
    await writeFile(join(f.dir, 'film.mp4'), '0123456789AB')
    const changed = await f.call(path, { token: f.token, headers: { 'if-none-match': tag } })
    expect(changed.status).toBe(200); expect(changed.body).toBe('0123456789AB'); expect(changed.headers.etag).not.toBe(tag)
    const upload = await f.call(`/upload?${new URLSearchParams({ project: f.dir, name: 'phone.mp4' })}`, { token: f.token, raw: 'real footage bytes' })
    expect(upload.status).toBe(200); expect(JSON.parse(upload.body)).toEqual({ name: 'phone.mp4', content: 'real footage bytes' })
    const file = f.importFile.mock.calls[0][0]
    await expect(readFile(file)).rejects.toThrow()
  })
  it('pins cached ranges to a revision and rejects same-size rewrites even with restored mtime', async () => {
    const f = await fixture(), file = join(f.dir, 'film.mp4')
    const path = `/media?${new URLSearchParams({ project: f.dir, file: 'film.mp4' })}`
    const first = await f.call(path, { token: f.token, method: 'HEAD' })
    expect(first.headers['x-agentshot-range-cache']).toBe('1')
    const headers = { range: 'bytes=2-5', 'if-match': first.headers.etag as string, 'x-agentshot-range-cache': '1' }
    const block = await f.call(path, { token: f.token, headers })
    expect(block.status).toBe(206); expect(block.body).toBe('2345')
    const before = await stat(file)
    await writeFile(file, 'ABCDEFGHIJ'); await utimes(file, before.atime, before.mtime)
    expect((await f.call(path, { token: f.token, headers })).status).toBe(412)
    const changed = await f.call(path, { token: f.token, method: 'HEAD' })
    expect(changed.headers.etag).not.toBe(first.headers.etag)
    expect((await f.call(path, { token: f.token, headers: { ...headers, 'if-match': changed.headers.etag as string } })).body).toBe('CDEF')
    expect((await f.call(path, { token: f.token, headers: { 'x-agentshot-range-cache': '1' } })).status).toBe(400)
    for (const range of ['bytes=-0', 'bytes=5-2', 'bytes=0-1,4-5', 'bytes=9007199254740992-']) {
      expect((await f.call(path, { token: f.token, headers: { range } })).status).toBe(416)
    }
    // Standard If-Range mismatch falls back to the whole representation for older players.
    const fallback = await f.call(path, { token: f.token, headers: { range: 'bytes=0-1', 'if-range': first.headers.etag as string } })
    expect(fallback.status).toBe(200); expect(fallback.body).toBe('ABCDEFGHIJ')
  })
  it('tags what the phone keeps, and says "unchanged" in a few bytes when it already has it', async () => {
    const f = await fixture()
    const ask = (have?: string) => f.call('/rpc', { token: f.token, headers: have ? { 'if-none-match': have } : {}, body: { method: 'project:peek', args: [f.dir] } })
    const first = await ask()
    expect(first.status).toBe(200); expect(JSON.parse(first.body)).toEqual({ method: 'project:peek', args: [f.dir] })
    const tag = first.headers.etag as string
    expect(tag).toMatch(/^"[\w-]+"$/)
    const again = await ask(tag)
    expect(again.status).toBe(304); expect(again.body).toBe('')
    // something else (the answer changed): all of it, with its new tag
    f.invoke.mockResolvedValueOnce({ method: 'project:peek', args: [f.dir], title: 'Renamed' })
    const changed = await ask(tag)
    expect(changed.status).toBe(200); expect(JSON.parse(changed.body).title).toBe('Renamed'); expect(changed.headers.etag).not.toBe(tag)
    // answers that aren't kept stay untagged
    expect((await f.call('/rpc', { token: f.token, body: { method: 'agent:models', args: [] } })).headers.etag).toBeUndefined()
    // and a project that isn't this phone's isn't peeked at
    expect((await f.call('/rpc', { token: f.token, body: { method: 'project:peek', args: ['/elsewhere'] } })).status).toBe(403)
  })
  it('replays complete agent state when a phone reconnects', async () => {
    const f = await fixture()
    f.bridge.publish('agui', f.dir, { type: 'MESSAGES_SNAPSHOT', messages: [{ id: 'm1', role: 'user', content: 'Cut the ums' }] })
    f.bridge.publish('agui', f.dir, { type: 'RUN_STARTED' })
    f.bridge.publish('agui', f.dir, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Working' })
    const event = await new Promise<Record<string, any>>((ok, fail) => {
      const req = request(`https://127.0.0.1:${f.port}/events`, { rejectUnauthorized: false, headers: { authorization: `Bearer ${f.token}` } }, res => {
        let content = ''
        res.on('data', chunk => { content += chunk; if (content.includes('\n\n')) { ok(JSON.parse(content.split('\n')[0].slice(6))); res.destroy(); req.destroy() } })
      }); req.on('error', fail); req.end()
    })
    expect(event.channel).toBe('agent:state'); expect(event.args[1].messages[0].content).toBe('Cut the ums'); expect(event.args[1].streaming.text).toBe('Working'); expect(event.args[1].busy).toBe(true)
  })
})
  it('orders LAN addresses before Tailscale and reports Tailscale status and /hello urls', async () => {
    expect(isTailscale('100.64.0.1')).toBe(true)
    expect(isTailscale('100.127.255.254')).toBe(true)
    expect(isTailscale('100.63.255.255')).toBe(false)
    expect(isTailscale('100.128.0.1')).toBe(false)
    expect(isTailscale('192.168.1.20')).toBe(false)
    const list = reachableIps({
      lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '', internal: true, cidr: '127.0.0.1/8' }],
      utun4: [{ address: '100.101.102.103', netmask: '255.192.0.0', family: 'IPv4', mac: '', internal: false, cidr: '100.101.102.103/10' }],
      en0: [{ address: '192.168.1.42', netmask: '255.255.255.0', family: 'IPv4', mac: '', internal: false, cidr: '192.168.1.42/24' }],
    })
    expect(list).toEqual(['192.168.1.42', '100.101.102.103'])
    const f = await fixture()
    const hello = await f.call('/hello', { token: f.token })
    expect(hello.status).toBe(200)
    expect(JSON.parse(hello.body).urls).toEqual(f.status.addresses)
  })

it('takes several notes given together, and no more than a batch', () => {
  const notes = [{ text: 'Blur this', anchor: { t0: 4, box: { x: .1, y: .1, w: .2, h: .2 } } }, { text: 'Make it shorter' }]
  expect(() => mobileArgs('agent:send', ['/p', { text: '', notes }])).not.toThrow()
  expect(() => mobileArgs('agent:send', ['/p', { text: '', notes: [] }])).toThrow()
  expect(() => mobileArgs('agent:send', ['/p', { text: '', notes: Array(21).fill({ text: 'x' }) }])).toThrow()
  expect(() => mobileArgs('agent:send', ['/p', { text: '', notes: [{ text: 'x', extra: 1 }] }])).toThrow()
})

it('reads AgentShot’s guides for the hosted server, about no project', () => {
  expect(mobileArgs('outside:guide', ['short-form'])).toEqual(['short-form'])
  expect(mobileArgs('outside:guide', ['video-editing', 'references/craft.md'])).toEqual(['video-editing', 'references/craft.md'])
  expect(projectArgument('outside:guide')).toBe(false)
  expect(() => mobileArgs('outside:guide', ['../etc'])).toThrow()
  expect(() => mobileArgs('outside:guide', ['short-form', 'x'.repeat(300)])).toThrow()
})

it('runs the MCP tools for the hosted server, on one of the caller’s own projects', () => {
  // AgentShot in Claude or ChatGPT (remote-mcp) lists and calls the same tools as the MCP server on a computer
  expect(mobileArgs('outside:tools', [])).toEqual([])
  expect(mobileArgs('outside:call', ['/space/p', 'edit_timeline', { edits: [{ op: 'split', at: 2 }] }])).toEqual(['/space/p', 'edit_timeline', { edits: [{ op: 'split', at: 2 }] }])
  expect(projectArgument('outside:call')).toBe(true) // a lessee's own project only, as for every project call
  expect(() => mobileArgs('outside:call', ['/space/p', 'Edit Timeline!', {}])).toThrow()
  expect(() => mobileArgs('outside:call', ['/space/p', 'x'.repeat(65), {}])).toThrow()
  expect(() => mobileArgs('outside:call', ['/space/p', 'projects', 'not an object'])).toThrow()
})

it('validates anchors and rejects path-bearing or unknown fields', () => {
  expect(() => mobileArgs('agent:send', ['/project', { text: 'Blur', anchor: { t0: 2, t1: 1 } }])).toThrow()
  expect(() => mobileArgs('agent:send', ['/project', { text: 'Blur', anchor: { t0: 2, box: { x: .8, y: 0, w: .5, h: .2 } } }])).toThrow()
  expect(() => mobileArgs('project:createMotion', [{ aspect: '16:9', files: ['/etc/passwd'] }])).toThrow()
  expect(() => mobileArgs('browser:navigate', ['file:///etc/passwd'])).toThrow()
  expect(() => mobileArgs('__proto__', [])).toThrow()
  expect(mobileArgs('clip:save', ['/project', 'intro', 'Title', '<div></div>', 4, true])).toEqual(['/project', 'intro', 'Title', '<div></div>', 4, true])
  expect(mobileArgs('clip:move', ['/project', 'intro', 'el-1', 10, -5])).toEqual(['/project', 'intro', 'el-1', 10, -5])
  expect(mobileArgs('media:thumbnails', ['/project', 'media/a.mp4', 8, 0, 10])).toEqual(['/project', 'media/a.mp4', 8, 0, 10])
  expect(mobileArgs('export:run', ['/project', { preset: 'landscape', fit: 'crop', captions: 'burn', captionColor: '#ffffff' }])).toHaveLength(2)
  expect(() => mobileArgs('media:thumbnails', ['/project', '../secret.mp4', 8])).toThrow()
})

describe('cloud & home worker extensions', () => {
  it('persists TLS cert, workerSecret and paired devices across restarts when stateFile is set', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentshot-worker-persist-')); folders.push(root)
    const stateFile = join(root, 'bridge.json')
    const opts = {
      stateFile,
      invoke: async (method: string) => ({ method }),
      projects: () => [{ dir: root }],
      importFile: async () => ({}),
      galleryFile: () => new Response('ok'),
    }
    const b1 = new MobileBridge(opts, () => ['127.0.0.1']); bridges.push(b1)
    const st1 = await b1.start()
    const creds1 = b1.workerCredentials()
    const client = new WorkerClient({ projectsRoot: () => root, onEvent: () => {} })
    const paired = await client.pair({ url: st1.addresses[0], code: st1.code!, name: 'MacBook' })
    expect(paired.connected).toBe(true)
    await b1.stop()

    // Restart a new bridge instance with the same stateFile: fingerprint, secret and paired token survive
    const b2 = new MobileBridge(opts, () => ['127.0.0.1']); bridges.push(b2)
    const st2 = await b2.start()
    expect(st2.fingerprint).toBe(st1.fingerprint)
    expect(b2.workerCredentials().secret).toBe(creds1.secret)
    await client.connect({ ...paired.active!, urls: st2.addresses, activeUrl: st2.addresses[0] })
    expect(await client.rpc('app:info', [])).toEqual({ method: 'app:info' })
    client.disconnect()
  })

  it('authenticates stateless HMAC worker lease tokens, resumable uploads, and Mac <-> Worker delta project sync', async () => {
    const workerRoot = await mkdtemp(join(tmpdir(), 'agentshot-worker-projects-')); folders.push(workerRoot)
    const macRoot = await mkdtemp(join(tmpdir(), 'agentshot-mac-projects-')); folders.push(macRoot)
    const knownProjects = new Set<string>()
    const syncedDirs: string[] = []

    const bridge = new MobileBridge(
      {
        projectsRoot: () => workerRoot,
        onProjectSynced: dir => { knownProjects.add(dir); syncedDirs.push(dir) },
        invoke: async (method, args) => {
          if (method === 'project:recent') return [...knownProjects].map(dir => ({ dir }))
          return { method, args }
        },
        projects: () => [...knownProjects].map(dir => ({ dir })),
        importFile: async (file, dir) => {
          const target = dir || join(workerRoot, 'imported')
          await mkdir(target, { recursive: true })
          const content = await readFile(file, 'utf8')
          await writeFile(join(target, basename(file)), content)
          knownProjects.add(target)
          return { dir: target, size: content.length }
        },
        galleryFile: () => new Response('ok'),
        pool: true,
      },
      () => ['127.0.0.1'],
    )
    bridges.push(bridge)
    await bridge.start()
    const creds = bridge.workerCredentials()
    // a cloud worker, leased to this person (what the account tells it with each heartbeat)
    bridge.setLease({ userId: 'user_42', until: Date.now() + 60_000 })
    const leaseToken = signWorkerToken(creds.secret, 'user_42', true, Date.now() + 60_000)

    const pulledDirs: string[] = []
    const client = new WorkerClient({
      projectsRoot: () => macRoot,
      onEvent: () => {},
      onProjectPulled: dir => { pulledDirs.push(dir) },
    })
    await client.connect({
      id: 'pool-worker-1',
      name: 'Home Pool Worker',
      urls: creds.urls,
      fingerprint: creds.fingerprint!,
      token: leaseToken,
      pool: true,
    })

    // 1. Resumable chunked upload from client to worker
    const sampleVideo = join(macRoot, 'source.mp4')
    const payload = '0123456789abcdefghijklmnopqrstuvwxyz'
    await writeFile(sampleVideo, payload)
    const imported = (await client.uploadFile(sampleVideo, undefined, 10)) as { dir: string; size: number }
    expect(imported.size).toBe(payload.length)

    // 2. Byte-range media streaming from worker to Desktop client
    const rangeRes = await client.fetchMedia(imported.dir, 'source.mp4', 'bytes=10-15')
    expect(rangeRes.status).toBe(206)
    expect(await rangeRes.text()).toBe('abcdef')

    // 3. Push a self-contained Mac project (with .agent.sqlite, .git, media, and project.json) to Worker
    const localProj = join(macRoot, 'my-edit')
    await mkdir(join(localProj, 'media'), { recursive: true })
    await mkdir(join(localProj, '.git'), { recursive: true })
    await writeFile(join(localProj, 'media', 'clip.mp4'), 'video-bytes-12345')
    await writeFile(join(localProj, '.agent.sqlite'), 'sqlite-conversation-state')
    await writeFile(join(localProj, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(join(localProj, 'project.json'), JSON.stringify({ id: 'p1', title: 'My Edit', dir: localProj }))

    const push1 = await client.pushProject(localProj)
    expect(push1.uploaded).toBe(4)
    expect(push1.skipped).toBe(0)
    expect(syncedDirs).toContain(push1.remoteDir)

    // Second push skips unchanged media/clip.mp4
    const push2 = await client.pushProject(localProj)
    expect(push2.skipped).toBe(1)

    // 4. Pull the project from Worker to a fresh local folder on another machine
    const freshMacDir = join(macRoot, 'pulled-edit')
    const pull1 = await client.pullProject(push1.remoteDir, freshMacDir)
    expect(pull1.downloaded).toBe(4)
    expect(pull1.skipped).toBe(0)
    expect(pulledDirs).toContain(freshMacDir)
    expect(await readFile(join(freshMacDir, '.agent.sqlite'), 'utf8')).toBe('sqlite-conversation-state')
    const pulledJson = JSON.parse(await readFile(join(freshMacDir, 'project.json'), 'utf8')) as { dir: string }
    expect(pulledJson.dir).toBe(freshMacDir)

    // Second pull skips unchanged media/clip.mp4
    const pull2 = await client.pullProject(push1.remoteDir, freshMacDir)
    expect(pull2.skipped).toBe(1)

    client.disconnect()
  })

  it('rejects expired, tampered, or wrong-secret HMAC lease tokens and enforces upload & sync security boundaries', async () => {
    const f = await fixture()
    const creds = f.bridge.workerCredentials()

    // Expired token rejected
    const expired = signWorkerToken(creds.secret, 'user_1', false, Date.now() - 1_000)
    expect((await f.call('/hello', { token: expired })).status).toBe(401)

    // Wrong workerSecret rejected
    const wrongSecret = signWorkerToken('x'.repeat(48), 'user_1', false, Date.now() + 60_000)
    expect((await f.call('/hello', { token: wrongSecret })).status).toBe(401)

    // Tampered payload rejected
    const valid = signWorkerToken(creds.secret, 'user_1', false, Date.now() + 60_000)
    const parts = valid.split('.')
    const tampered = `${parts[0]}.${Number(parts[1]) + 1000}.${parts[2]}.${parts[3]}`
    expect((await f.call('/hello', { token: tampered })).status).toBe(401)

    // Resumable upload validation: bad filenames, bad sizes, wrong offsets, and unknown upload IDs
    expect((await f.call('/upload/init?name=../evil.mp4&size=10', { token: valid, body: {} })).status).toBe(400)
    expect((await f.call('/upload/init?name=.hidden.mp4&size=10', { token: valid, body: {} })).status).toBe(400)
    expect((await f.call('/upload/init?name=ok.mp4&size=0', { token: valid, body: {} })).status).toBe(413)
    expect((await f.call('/upload?id=nonexistent', { token: valid })).status).toBe(404)
    expect((await f.call('/upload?id=nonexistent&offset=0', { token: valid, method: 'PATCH', raw: 'abc' })).status).toBe(404)

    const initRes = await f.call(`/upload/init?${new URLSearchParams({ project: f.dir, name: 'chunked.mp4', size: '6' })}`, { token: valid, body: {} })
    expect(initRes.status).toBe(200)
    const { id: upId } = JSON.parse(initRes.body) as { id: string }
    // Wrong offset returns 409
    expect((await f.call(`/upload?id=${upId}&offset=3`, { token: valid, method: 'PATCH', raw: 'abc' })).status).toBe(409)
    // Valid first chunk (3 bytes)
    const p1 = await f.call(`/upload?id=${upId}&offset=0`, { token: valid, method: 'PATCH', raw: 'abc' })
    expect(p1.status).toBe(200)
    expect(JSON.parse(p1.body)).toMatchObject({ done: false, offset: 3 })
    // Valid second chunk completes and imports
    const p2 = await f.call(`/upload?id=${upId}&offset=3`, { token: valid, method: 'PATCH', raw: 'def' })
    expect(p2.status).toBe(200)
    expect(JSON.parse(p2.body)).toMatchObject({ done: true, offset: 6, result: { name: 'chunked.mp4', content: 'abcdef' } })

    // Project sync traversal & symlink escape checks
    for (const badFile of ['../secret', 'a/../../etc/passwd', 'file.tmp', 'back\\slash']) {
      expect((await f.call(`/project/file?${new URLSearchParams({ project: f.dir, file: badFile })}`, { token: valid })).status).toBe(400)
      expect((await f.call(`/project/file?${new URLSearchParams({ project: f.dir, file: badFile })}`, { token: valid, raw: 'x' })).status).toBe(400)
    }
    await symlink('/etc/passwd', join(f.dir, 'sym.txt'))
    expect((await f.call(`/project/file?${new URLSearchParams({ project: f.dir, file: 'sym.txt' })}`, { token: valid })).status).toBe(404)
  })

  it('falls back across multiple worker URLs, rejects TLS fingerprint spoofing, and streams live SSE events to WorkerClient', async () => {
    const f = await fixture()
    f.bridge.publish('agui', f.dir, { type: 'RUN_STARTED' })
    const creds = f.bridge.workerCredentials()
    const token = signWorkerToken(creds.secret, 'user_9', false, Date.now() + 60_000)
    const { promise: jobEvent, resolve: onJobEvent } = Promise.withResolvers<unknown[]>()
    const client = new WorkerClient({
      projectsRoot: () => f.dir,
      onEvent: (channel, ...args) => {
        if (channel === 'agent:state') {
          f.bridge.publish('jobs', [{ id: 'j1', title: 'Rendering on cloud worker' }])
        } else if (channel === 'jobs') {
          onJobEvent(args)
        }
      },
    })

    // Rejects wrong TLS certificate fingerprint
    await expect(
      client.connect({ id: 'w-spoof', name: 'Spoofed', urls: creds.urls, fingerprint: 'f'.repeat(64), token }),
    ).rejects.toThrow(/Could not reach worker/)

    // Falls back past dead primary address (127.0.0.1:1) to the working address
    const st = await client.connect({
      id: 'w-multi',
      name: 'Multi-Address Worker',
      urls: ['https://127.0.0.1:1', ...creds.urls],
      fingerprint: creds.fingerprint!,
      token,
    })
    expect(st.connected).toBe(true)
    expect(st.active?.activeUrl).toBe(creds.urls[0])

    expect(await jobEvent).toEqual([[{ id: 'j1', title: 'Rendering on cloud worker' }]])
    client.disconnect()
  })

  it('on a cloud worker: a cloud token works only while its holder leases it, and each lessee sees only what they made', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentshot-pool-')); folders.push(root)
    const projects: { dir: string }[] = [{ dir: join(root, 'operators-own') }]
    let made = 0
    const invoke = vi.fn(async (method: string) => {
      if (method === 'project:recent') return projects
      if (method === 'project:createMotion') { const p = { dir: join(root, `made-${++made}`) }; projects.push(p); return p }
      return { method }
    })
    const bridge = new MobileBridge({ invoke, projects: () => projects, importFile: async () => null, galleryFile: () => new Response(''), stateFile: join(root, 'bridge.json'), pool: true }); bridges.push(bridge)
    const status = await bridge.start()
    const port = new URL(status.addresses[0]).port
    const secretOf = () => (bridge.workerCredentials() as { secret: string }).secret
    const rpc = (token: string, method: string, args: unknown[] = []) => new Promise<{ status: number; body: unknown }>((ok, fail) => {
      const data = JSON.stringify({ method, args })
      const req = request(`https://127.0.0.1:${port}/rpc`, { rejectUnauthorized: false, method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-length': String(Buffer.byteLength(data)) } }, res => {
        const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => ok({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') })); res.on('error', fail)
      }); req.on('error', fail); req.end(data)
    })
    const until = Date.now() + 60 * 60_000
    const maya = signWorkerToken(secretOf(), 'user_maya', true, until)
    const sam = signWorkerToken(secretOf(), 'user_sam', true, until)

    // not leased to anyone yet: a cloud token is refused
    expect((await rpc(maya, 'project:recent')).status).toBe(401)

    // leased to Maya: she works, makes a project, and sees only that one (not the operator's)
    bridge.setLease({ userId: 'user_maya', until })
    expect((await rpc(sam, 'project:recent')).status).toBe(401)
    const mine = (await rpc(maya, 'project:createMotion', [{ title: 'Maya', aspect: '16:9' }])).body as { dir: string }
    expect((await rpc(maya, 'project:recent')).body).toEqual([mine])
    expect((await rpc(maya, 'project:open', [projects[0].dir])).status).toBe(403)
    // the worker's own settings stay the worker's
    expect((await rpc(maya, 'memory:list')).status).toBe(403)
    expect((await rpc(maya, 'keys:set', ['OPENAI_API_KEY', 'x'])).status).toBe(403)

    // the lease moves to Sam: Maya's token stops at once; Sam doesn't see Maya's project
    bridge.setLease({ userId: 'user_sam', until })
    expect((await rpc(maya, 'project:recent')).status).toBe(401)
    expect((await rpc(sam, 'project:recent')).body).toEqual([])
    expect((await rpc(sam, 'project:open', [mine.dir])).status).toBe(403)

    // released: nobody's cloud token works; who made what survives a restart
    bridge.setLease(undefined)
    expect((await rpc(sam, 'project:recent')).status).toBe(401)
    expect(JSON.parse(await readFile(join(root, 'bridge.json'), 'utf8')).owners).toEqual([[mine.dir, 'user_maya']])
  })

  it('on a cloud worker: reports how long its lessee has been away and whether anything still runs for them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentshot-idle-')); folders.push(root)
    let jobRunning = false
    const bridge = new MobileBridge({
      invoke: async () => [], projects: () => [], importFile: async () => null, galleryFile: () => new Response(''),
      stateFile: join(root, 'bridge.json'), pool: true, busy: () => jobRunning,
    }); bridges.push(bridge)
    const port = new URL((await bridge.start()).addresses[0]).port
    const until = Date.now() + 60 * 60_000
    const maya = signWorkerToken((bridge.workerCredentials() as { secret: string }).secret, 'user_maya', true, until)
    const ask = () => new Promise<number>((ok, fail) => {
      const data = JSON.stringify({ method: 'project:recent', args: [] })
      const req = request(`https://127.0.0.1:${port}/rpc`, { rejectUnauthorized: false, method: 'POST', headers: { authorization: `Bearer ${maya}`, 'content-length': String(Buffer.byteLength(data)) } }, res => { res.resume(); res.on('end', () => ok(res.statusCode!)) })
      req.on('error', fail); req.end(data)
    })
    const away = (ms: number) => { (bridge as unknown as { lastActive: number }).lastActive = Date.now() - ms }

    expect(bridge.activity()).toBeUndefined() // not leased: nothing to report
    bridge.setLease({ userId: 'user_maya', until })
    expect(bridge.activity()).toMatchObject({ user: 'user_maya', busy: false })
    expect(bridge.activity()!.idleMs).toBeLessThan(1_000) // a new lease starts fresh

    away(20 * 60_000)
    expect(bridge.activity()!.idleMs).toBeGreaterThanOrEqual(20 * 60_000)
    expect(await ask()).toBe(200) // asking anything counts as using it
    expect(bridge.activity()!.idleMs).toBeLessThan(1_000)

    // a turn that starts and ends between two heartbeats still counts as use
    away(20 * 60_000)
    bridge.publish('agui', '/p', { type: 'RUN_STARTED', threadId: 't', runId: 'r0' })
    bridge.publish('agui', '/p', { type: 'RUN_FINISHED', threadId: 't', runId: 'r0' })
    expect(bridge.activity()!.idleMs).toBeLessThan(1_000)

    // the agent working on a project keeps it busy until its run ends
    away(20 * 60_000)
    bridge.publish('agui', '/p', { type: 'RUN_STARTED', threadId: 't', runId: 'r' })
    expect(bridge.activity()!.busy).toBe(true)
    bridge.publish('agui', '/p', { type: 'RUN_FINISHED', threadId: 't', runId: 'r' })
    // done: idle from when it ended, not from the last request before it
    expect(bridge.activity()).toMatchObject({ busy: false })
    expect(bridge.activity()!.idleMs).toBeLessThan(1_000)
    // and so does any job (a render, a transcription)
    jobRunning = true
    expect(bridge.activity()!.busy).toBe(true)

    // the lease moves on: a fresh start for the next person, nothing for nobody
    bridge.setLease({ userId: 'user_sam', until })
    expect(bridge.activity()).toMatchObject({ user: 'user_sam' })
    expect(bridge.activity()!.idleMs).toBeLessThan(1_000)
    bridge.setLease(undefined)
    expect(bridge.activity()).toBeUndefined()
  })

  it('on a cloud worker: an upload the phone walked away from stops counting as work, and is dropped after an hour', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentshot-stale-')); folders.push(root)
    const bridge = new MobileBridge({
      invoke: async () => [], projects: () => [], importFile: async () => null, galleryFile: () => new Response(''),
      stateFile: join(root, 'bridge.json'), pool: true,
    }); bridges.push(bridge)
    const port = new URL((await bridge.start()).addresses[0]).port
    const until = Date.now() + 60 * 60_000
    const maya = signWorkerToken((bridge.workerCredentials() as { secret: string }).secret, 'user_maya', true, until)
    bridge.setLease({ userId: 'user_maya', until })
    // half of a file, then the phone goes away
    const init = await new Promise<{ id: string }>((ok, fail) => {
      const req = request(`https://127.0.0.1:${port}/upload/init?name=clip.mp4&size=100`, { rejectUnauthorized: false, method: 'POST', headers: { authorization: `Bearer ${maya}`, 'content-length': '0' } }, res => {
        const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => ok(JSON.parse(Buffer.concat(chunks).toString()))); res.on('error', fail)
      }); req.on('error', fail); req.end()
    })
    const uploads = (bridge as unknown as { uploads: Map<string, { touched: number; folder: string }> }).uploads
    expect(bridge.activity()!.busy).toBe(true) // just started: work running
    uploads.get(init.id)!.touched = Date.now() - 11 * 60_000
    expect(bridge.activity()!.busy).toBe(false) // nothing sent for 10 minutes: not work any more
    const folder = uploads.get(init.id)!.folder
    uploads.get(init.id)!.touched = Date.now() - 61 * 60_000
    bridge.activity()
    await vi.waitFor(() => expect(uploads.has(init.id)).toBe(false))
    await vi.waitFor(async () => expect(await readFile(join(folder, 'clip.mp4')).catch(() => 'gone')).toBe('gone'))
  })

  it('on a cloud worker: a full space takes no new work that writes, but still opens and reads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentshot-full-')); folders.push(root)
    const invoke = vi.fn(async (method: string) => (method === 'project:recent' ? [] : { method }))
    let full = false
    const quota = { ensureRoom: () => { if (full) throw new SpaceError(507, 'Your AgentShot space is full (20.0 of 20.0 GB). Delete a project or some files to make room.') }, add: () => {} }
    const bridge = new MobileBridge({ invoke, projects: () => [], importFile: async () => null, galleryFile: () => new Response(''), stateFile: join(root, 'bridge.json'), pool: true, quota }); bridges.push(bridge)
    const port = new URL((await bridge.start()).addresses[0]).port
    const until = Date.now() + 60 * 60_000
    const maya = signWorkerToken((bridge.workerCredentials() as { secret: string }).secret, 'user_maya', true, until)
    bridge.setLease({ userId: 'user_maya', until })
    const rpc = (method: string, args: unknown[] = []) => new Promise<{ status: number; body: { error?: string } }>((ok, fail) => {
      const data = JSON.stringify({ method, args })
      const req = request(`https://127.0.0.1:${port}/rpc`, { rejectUnauthorized: false, method: 'POST', headers: { authorization: `Bearer ${maya}`, 'content-length': String(Buffer.byteLength(data)) } }, res => {
        const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => ok({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') })); res.on('error', fail)
      }); req.on('error', fail); req.end(data)
    })
    expect((await rpc('project:createMotion', [{ title: 'A', aspect: '16:9' }])).status).toBe(200)
    full = true
    const refused = await rpc('project:createMotion', [{ title: 'B', aspect: '16:9' }])
    expect(refused.status).toBe(507)
    expect(refused.body.error).toMatch(/space is full/)
    expect(invoke.mock.calls.filter(c => c[0] === 'project:createMotion')).toHaveLength(1) // the second never ran
    expect((await rpc('project:recent')).status).toBe(200) // reading is fine
  })

  it('on a cloud worker: a chat’s tools in a full space still open the editor and delete files, and take no new work', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentshot-full-chat-')); folders.push(root)
    const dir = join(root, 'film')
    const invoke = vi.fn(async (method: string) => ({ method }))
    const quota = { ensureRoom: () => { throw new SpaceError(507, 'Your AgentShot space is full (20.0 of 20.0 GB). Delete a project or some files to make room.') }, add: () => {} }
    const bridge = new MobileBridge({ invoke, projects: () => [{ dir }], importFile: async () => null, galleryFile: () => new Response(''), stateFile: join(root, 'bridge.json'), pool: true, quota }); bridges.push(bridge)
    const port = new URL((await bridge.start()).addresses[0]).port
    const until = Date.now() + 60 * 60_000
    const maya = signWorkerToken((bridge.workerCredentials() as { secret: string }).secret, 'user_maya', true, until)
    bridge.setLease({ userId: 'user_maya', until });
    (bridge as unknown as { claim(r: unknown, who: string): void }).claim({ dir }, 'user_maya')
    const call = (name: string, args: Record<string, unknown> = {}) => new Promise<{ status: number; body: { error?: string } }>((ok, fail) => {
      const data = JSON.stringify({ method: 'outside:call', args: [dir, name, args] })
      const req = request(`https://127.0.0.1:${port}/rpc`, { rejectUnauthorized: false, method: 'POST', headers: { authorization: `Bearer ${maya}`, 'content-length': String(Buffer.byteLength(data)) } }, res => {
        const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => ok({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') })); res.on('error', fail)
      }); req.on('error', fail); req.end(data)
    })
    // looking, and making room
    for (const name of ['projects', 'project_state', 'open_editor', 'editor_view']) expect((await call(name)).status, name).toBe(200)
    expect((await call('editor_call', { method: 'project:removeFiles', args: [dir, ['media/big.mp4']] })).status).toBe(200)
    expect((await call('editor_call', { method: 'history:log', args: [dir] })).status).toBe(200)
    // new work that writes: the agent's tools, and the page's own edits
    for (const name of ['edit_timeline', 'ffmpeg', 'generate_music']) {
      const r = await call(name)
      expect(r.status, name).toBe(507)
      expect(r.body.error).toMatch(/space is full/)
    }
    expect((await call('editor_call', { method: 'timeline:edit', args: [dir, [{ op: 'split', at: 2 }]] })).status).toBe(507)
    expect((await call('editor_call', { method: 'export:run', args: [dir, { preset: 'original', captions: 'none' }] })).status).toBe(507)
    expect(invoke.mock.calls.filter(c => c[0] === 'outside:call')).toHaveLength(6)
  })

  it('on a cloud worker: the editor page can’t reach the worker’s own settings by way of a chat tool', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentshot-private-chat-')); folders.push(root)
    const dir = join(root, 'film')
    const invoke = vi.fn(async (method: string) => ({ method }))
    const bridge = new MobileBridge({ invoke, projects: () => [{ dir }], importFile: async () => null, galleryFile: () => new Response(''), stateFile: join(root, 'bridge.json'), pool: true }); bridges.push(bridge)
    const port = new URL((await bridge.start()).addresses[0]).port
    const until = Date.now() + 60 * 60_000
    const maya = signWorkerToken((bridge.workerCredentials() as { secret: string }).secret, 'user_maya', true, until)
    bridge.setLease({ userId: 'user_maya', until });
    (bridge as unknown as { claim(r: unknown, who: string): void }).claim({ dir }, 'user_maya')
    const rpc = (method: string, args: unknown[]) => new Promise<{ status: number; body: { error?: string } }>((ok, fail) => {
      const data = JSON.stringify({ method, args })
      const req = request(`https://127.0.0.1:${port}/rpc`, { rejectUnauthorized: false, method: 'POST', headers: { authorization: `Bearer ${maya}`, 'content-length': String(Buffer.byteLength(data)) } }, res => {
        const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => ok({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') })); res.on('error', fail)
      }); req.on('error', fail); req.end(data)
    })
    // refused when asked for directly, and just the same wrapped in the page's call
    expect((await rpc('tools:install', ['whisper-large'])).status).toBe(403)
    for (const method of ['tools:install', 'tools:remove', 'keys:set', 'memory:list', 'browser:state']) {
      const r = await rpc('outside:call', [dir, 'editor_call', { method, args: ['whisper-large'] }])
      expect(r.status, method).toBe(403)
      expect(r.body.error).toBe('Not available on a cloud worker')
    }
    expect(invoke).not.toHaveBeenCalled()
    // what the page is for goes through
    expect((await rpc('outside:call', [dir, 'editor_call', { method: 'tools:list', args: [] }])).status).toBe(200)
    expect((await rpc('outside:call', [dir, 'edit_timeline', { edits: [] }])).status).toBe(200)
  })

  it('refuses cloud tokens on a computer that is not a cloud worker', async () => {
    const f = await fixture()
    const token = signWorkerToken((f.bridge.workerCredentials() as { secret: string }).secret, 'user_maya', true, Date.now() + 60_000)
    f.bridge.setLease({ userId: 'user_maya', until: Date.now() + 60_000 })
    expect((await f.call('/rpc', { token, body: { method: 'project:recent', args: [] } })).status).toBe(401)
  })

  it('on a cloud worker, accepts a lease that began since the last heartbeat by asking the account then', async () => {
    let leasedTo: string | undefined
    const bridge: MobileBridge = new MobileBridge({
      invoke: async () => [], projects: () => [], importFile: async () => null, galleryFile: () => new Response(''), pool: true,
      refreshLease: async () => { bridge.setLease(leasedTo ? { userId: leasedTo, until: Date.now() + 60_000 } : undefined) },
    }); bridges.push(bridge)
    const port = new URL((await bridge.start()).addresses[0]).port
    const token = signWorkerToken((bridge.workerCredentials() as { secret: string }).secret, 'user_maya', true, Date.now() + 60_000)
    const hello = () => new Promise<number>((ok, fail) => {
      const req = request(`https://127.0.0.1:${port}/hello`, { rejectUnauthorized: false, headers: { authorization: `Bearer ${token}` } }, res => { res.resume(); ok(res.statusCode!) }); req.on('error', fail); req.end()
    })
    leasedTo = 'user_maya' // leased just now: the worker's last heartbeat didn't know
    expect(await hello()).toBe(200)
  })

  it('on a cloud worker, immediately refreshes when a freshly re-leased token arrives right after a 401, and says cloud session expired (not phone unpaired)', async () => {
    let leasedTo: string | undefined
    let refreshes = 0
    const bridge: MobileBridge = new MobileBridge({
      invoke: async () => [], projects: () => [], importFile: async () => null, galleryFile: () => new Response(''), pool: true,
      refreshLease: async () => { refreshes++; bridge.setLease(leasedTo ? { userId: leasedTo, until: Date.now() + 60_000 } : undefined) },
    }); bridges.push(bridge)
    const port = new URL((await bridge.start()).addresses[0]).port
    const secret = (bridge.workerCredentials() as { secret: string }).secret
    const ask = (token: string) => new Promise<{ status: number; body: string }>((ok, fail) => {
      const req = request(`https://127.0.0.1:${port}/hello`, { rejectUnauthorized: false, headers: { authorization: `Bearer ${token}` } }, res => {
        const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => ok({ status: res.statusCode!, body: Buffer.concat(chunks).toString() })); res.on('error', fail)
      }); req.on('error', fail); req.end()
    })
    // forged lease token doesn't even hit refreshLease
    const forged = await ask('lease.9999999999999.cG9vbDp1c2VyX21heWE.forged')
    expect(forged.status).toBe(401)
    expect(forged.body).not.toContain('Pair it again')
    expect(forged.body).toContain('cloud session expired')
    expect(refreshes).toBe(0)
    // expired lease: first request checks account, sees no lease, returns 401
    const oldToken = signWorkerToken(secret, 'user_maya', true, Date.now() + 60_000)
    const first = await ask(oldToken)
    expect(first.status).toBe(401)
    expect(first.body).not.toContain('Pair it again')
    expect(refreshes).toBe(1)
    // repeating the exact same un-leased token within 3s is still throttled
    expect((await ask(oldToken)).status).toBe(401)
    expect(refreshes).toBe(1)
    // client re-leases immediately (<3s later) and gets a new token: worker refreshes right away and accepts it
    leasedTo = 'user_maya'
    const newToken = signWorkerToken(secret, 'user_maya', true, Date.now() + 61_000)
    expect((await ask(newToken)).status).toBe(200)
    expect(refreshes).toBe(2)
  })

  it('on a stateless worker: serves a lessee only once their space is open, within their quota, inside their space', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentshot-stateless-')); folders.push(root)
    const projectsRoot = join(root, 'users', 'user_maya', 'projects'), elsewhere = join(root, 'elsewhere')
    await mkdir(join(projectsRoot, 'film'), { recursive: true }); await mkdir(elsewhere, { recursive: true })
    await symlink(elsewhere, join(projectsRoot, 'sneaky'))
    const projects = [{ dir: join(projectsRoot, 'film') }, { dir: join(projectsRoot, 'sneaky') }, { dir: elsewhere }]
    let open: string | undefined
    const used = { bytes: 0 }
    const { SpaceError } = await import('../src/main/user-space')
    const quota = {
      ensureRoom: (n: number) => { if (used.bytes + n > 1000) throw new SpaceError(507, 'Your AgentShot space is full') },
      add: (n: number) => { used.bytes += n },
    }
    const bridge = new MobileBridge({
      invoke: async () => ({ ok: true }), projects: () => projects, projectsRoot: () => projectsRoot,
      importFile: async () => ({ dir: join(projectsRoot, 'film') }), galleryFile: () => new Response(''), pool: true,
      session: () => open, quota,
    }); bridges.push(bridge)
    const port = new URL((await bridge.start()).addresses[0]).port
    const until = Date.now() + 60_000
    bridge.setLease({ userId: 'user_maya', until })
    const token = signWorkerToken((bridge.workerCredentials() as { secret: string }).secret, 'user_maya', true, until)
    const ask = (path: string, body?: unknown, method?: string) => new Promise<{ status: number; body: string }>((ok, fail) => {
      const data = body === undefined ? undefined : JSON.stringify(body)
      const req = request(`https://127.0.0.1:${port}${path}`, { rejectUnauthorized: false, method: method || (data ? 'POST' : 'GET'), headers: { authorization: `Bearer ${token}`, ...(data ? { 'content-length': String(Buffer.byteLength(data)) } : {}) } }, res => {
        const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => ok({ status: res.statusCode!, body: Buffer.concat(chunks).toString() })); res.on('error', fail)
      }); req.on('error', fail); req.end(data)
    })

    // leased, but the worker hasn't opened Maya's space yet: wait (503), not "reconnect" (401)
    const opening = await ask('/hello')
    expect(opening.status).toBe(503)
    expect(opening.body).toContain('Opening your space')
    open = 'user_maya'
    expect((await ask('/hello')).status).toBe(200)

    // the claim of a project made here, then inside the space only: not a link out of it, not another folder
    bridge['owners'].set(join(projectsRoot, 'film'), 'user_maya')
    bridge['owners'].set(join(projectsRoot, 'sneaky'), 'user_maya')
    bridge['owners'].set(elsewhere, 'user_maya')
    expect((await ask('/rpc', { method: 'project:open', args: [join(projectsRoot, 'film')] })).status).toBe(200)
    expect((await ask('/rpc', { method: 'project:open', args: [join(projectsRoot, 'sneaky')] })).status).toBe(403)
    expect((await ask('/rpc', { method: 'project:open', args: [elsewhere] })).status).toBe(403)

    // the quota: an upload that fits starts; one that doesn't is refused with why
    expect((await ask(`/upload/init?name=a.mp4&size=600`, {}, 'POST')).status).toBe(200)
    used.bytes = 900
    const full = await ask(`/upload/init?name=b.mp4&size=200`, {}, 'POST')
    expect(full.status).toBe(507)
    expect(full.body).toContain('space is full')
  })
})

describe('paired phones in Settings → Mobile', () => {
  it('shows the phone by its model, when it was last connected, and whether it is connected now', async () => {
    const f = await fixture()
    const [phone] = f.bridge.status().devices
    expect(phone).toMatchObject({ name: 'Test phone', online: false })
    expect(phone.lastSeen).toBeGreaterThan(Date.now() - 5000)
    // a newer app names itself on every request: the desktop takes that name over the one it paired with
    await f.call('/rpc', { token: f.token, headers: { 'x-agentshot-device': 'Samsung Galaxy S23' }, body: { method: 'project:recent', args: [] } })
    expect(f.bridge.status().devices[0].name).toBe('Samsung Galaxy S23')
  })
  it('replaces the old entry when the same phone pairs again, instead of listing it twice', async () => {
    const f = await fixture()
    await f.bridge.start()
    const first = JSON.parse((await f.call('/pair', { body: { code: f.bridge.status().code, name: 'Pixel 8', install: 'install-aaaaaaaa' } })).body).token as string
    const id = f.bridge.status().devices.find(d => d.name === 'Pixel 8')!.id
    await f.bridge.start()
    const again = JSON.parse((await f.call('/pair', { body: { code: f.bridge.status().code, name: 'Google Pixel 8', install: 'install-aaaaaaaa' } })).body).token as string
    expect(f.bridge.status().devices.map(d => d.name)).toEqual(['Test phone', 'Google Pixel 8'])
    expect(f.bridge.status().devices[1].id).toBe(id)
    // the old pairing is gone; the new one works
    expect((await f.call('/rpc', { token: first, body: { method: 'project:recent', args: [] } })).status).toBe(401)
    expect((await f.call('/rpc', { token: again, body: { method: 'project:recent', args: [] } })).status).toBe(200)
    // a different install is a different phone
    await f.bridge.start()
    await f.call('/pair', { body: { code: f.bridge.status().code, name: 'Pixel 8', install: 'install-bbbbbbbb' } })
    expect(f.bridge.status().devices).toHaveLength(3)
  })
  it('says what to do when a phone that was removed asks for something', async () => {
    const f = await fixture()
    f.bridge.revoke(f.bridge.status().devices[0].id)
    const res = await f.call('/rpc', { token: f.token, body: { method: 'project:recent', args: [] } })
    expect(res.status).toBe(401)
    expect(res.body).toContain('Pair it again')
  })
  it('keeps the last connected time across restarts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentshot-seen-')); folders.push(root)
    const opts = { stateFile: join(root, 'bridge.json'), invoke: async () => null, projects: () => [], importFile: async () => null, galleryFile: () => new Response('') }
    const b1 = new MobileBridge(opts, () => ['127.0.0.1']); bridges.push(b1)
    const st = await b1.start()
    const port = new URL(st.addresses[0]).port
    const body = JSON.stringify({ code: st.code, name: 'Pixel 8', install: 'install-cccccccc' })
    await new Promise<void>((ok, fail) => { const r = request(`https://127.0.0.1:${port}/pair`, { rejectUnauthorized: false, method: 'POST', headers: { 'content-length': String(Buffer.byteLength(body)) } }, res => { res.resume(); res.on('end', () => ok()) }); r.on('error', fail); r.end(body) })
    const seen = b1.status().devices[0].lastSeen
    await b1.stop()
    const b2 = new MobileBridge(opts, () => ['127.0.0.1']); bridges.push(b2)
    await b2.start()
    expect(b2.status().devices[0]).toMatchObject({ name: 'Pixel 8', lastSeen: seen, online: false })
  })
})
