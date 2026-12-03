// A person's cloud worker, as the hosted server reaches it: the bridge protocol (src/main/mobile-bridge.ts) over
// HTTPS, its certificate pinned by fingerprint (it signs its own), with the lease token the account service gave.
import { request, type IncomingMessage } from 'node:http'
import { connect, type TLSSocket } from 'node:tls'
import type { Readable } from 'node:stream'

export type Worker = { id: string; urls: string[]; fingerprint: string; token: string; expiresAt: number }

/** The worker said no (status), or didn't answer (status 0). */
export class WorkerError extends Error {
  status: number
  /** Nothing of the request reached the worker (it couldn't be reached, or wasn't the one leased): asking again, at
   *  another address or with a new lease, can't run anything twice. */
  unsent: boolean
  constructor(status: number, message: string, unsent = false) { super(message); this.status = status; this.unsent = unsent }
}

/** How long an address has to answer before it is given up. */
const CONNECT_MS = 10_000
/** How long the address a worker answered at last time has, alone, before all of them are tried at once. */
const FIRST_MS = 2500

/** A connection to the worker at one address, given only once its certificate is the one leased (it signs its own,
 *  so it is checked by fingerprint): the lease token and the request go to nothing else. */
function dial(w: Worker, url: URL, connectMs: number, tries?: Set<TLSSocket>): Promise<TLSSocket> {
  return new Promise((ok, fail) => {
    const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) || 443, rejectUnauthorized: false })
    tries?.add(socket)
    const timer = setTimeout(() => socket.destroy(new Error('timed out')), connectMs)
    // stays on: once the connection is handed over, the request hears of its errors too
    socket.on('error', e => { clearTimeout(timer); fail(new WorkerError(0, `The cloud worker can’t be reached (${e.message}).`, true)) })
    socket.once('secureConnect', () => {
      clearTimeout(timer)
      const got = (socket.getPeerCertificate()?.fingerprint256 || '').replaceAll(':', '').toLowerCase()
      if (got !== w.fingerprint.toLowerCase()) { socket.destroy(); return fail(new WorkerError(0, 'The cloud worker’s certificate didn’t match.', true)) }
      ok(socket)
    })
  })
}

/** The address each worker last answered at: tried first next time. */
const answered = new Map<string, string>()
// the mesh's addresses (Headscale gives 100.64.0.0/10, and names under mesh.manul.internal): how the cluster reaches a
// worker. A worker also lists its home network and container bridges, which can't be reached from here and would each
// be waited out before the mesh was tried.
const onMesh = (url: string) => {
  try {
    const host = new URL(url).hostname
    const m = /^100\.(\d+)\./.exec(host)
    return (!!m && Number(m[1]) >= 64 && Number(m[1]) <= 127) || host.endsWith('.mesh.manul.internal')
  } catch { return false }
}
/** The order to try a worker's addresses in: the one it last answered at, the mesh's, then the rest as it gave them. */
export function addressOrder(urls: string[], last?: string) {
  const rest = urls.filter(u => u !== last)
  return [...(last && urls.includes(last) ? [last] : []), ...rest.filter(onMesh), ...rest.filter(u => !onMesh(u))]
}

/** That the worker answered at [url] (for tests: as if it had). */
export const rememberAnswered = (id: string, url: string) => { answered.set(id, url) }

/** A connection to the worker. A worker lists all its addresses (its home network, container bridges, another VPN,
 *  the mesh), and from here most never answer: trying them one by one waited each out. So: the address it answered at
 *  last time, alone for a moment; then all the others at once, and the first to answer as this worker is used (the
 *  rest are let go). Nothing of the request has gone yet, whatever fails here. */
async function reach(w: Worker, connectMs: number): Promise<{ socket: TLSSocket; url: string }> {
  const urls = addressOrder(w.urls, answered.get(w.id))
  const last = answered.get(w.id)
  let first: unknown
  if (last && urls[0] === last) {
    try { return { socket: await dial(w, new URL(last), Math.min(FIRST_MS, connectMs)), url: last } } catch (e) { first = e; answered.delete(w.id) }
  }
  const rest = urls.filter(u => u !== last)
  // nowhere else to try: why the one address failed (its certificate isn't the leased one, say) is the answer
  if (!rest.length) throw first ?? new WorkerError(0, 'The cloud worker can’t be reached.', true)
  const tries = new Set<TLSSocket>()
  return new Promise((ok, fail) => {
    let left = rest.length, won = false
    for (const u of rest) {
      dial(w, new URL(u), connectMs, tries).then(socket => {
        if (won) { socket.destroy(); return }
        won = true
        // the others still trying are let go at once, not left to time out
        for (const t of tries) if (t !== socket) t.destroy()
        ok({ socket, url: u })
      }, e => { if (--left === 0 && !won) fail(e) })
    }
  })
}

/** One request to the worker, at the address it answers at; the response body is the caller's to read. */
export function open(w: Worker, path: string, o: { method: string; headers?: Record<string, string>; body?: Buffer | string | Readable; timeoutMs?: number; connectMs?: number }): Promise<IncomingMessage> {
  const go = async (): Promise<IncomingMessage> => {
    const reached = await reach(w, o.connectMs ?? CONNECT_MS)
    answered.set(w.id, reached.url)
    const socket = reached.socket, url = new URL(path, reached.url)
    return new Promise((ok, fail) => {
      // once it is on its way the worker may have begun the work: a failure from here on is never "ask again"
      const stopped = (e: Error) => fail(new WorkerError(0, `The cloud worker stopped answering (${e.message}).`))
      const req = request({
        createConnection: () => socket, host: url.hostname, port: url.port, path: url.pathname + url.search,
        method: o.method, headers: { authorization: `Bearer ${w.token}`, ...o.headers },
      }, res => { res.on('error', () => {}); ok(res) })
      // (the `timeout` option is only applied to a connection the request opens itself)
      req.setTimeout(o.timeoutMs ?? 30_000, () => req.destroy(new Error('timed out')))
      req.on('error', stopped)
      const body = o.body
      if (body && typeof (body as Readable).pipe === 'function') {
        const from = body as Readable
        from.pipe(req)
        // the sender went away halfway: the worker isn't left waiting for the rest
        from.once('error', e => req.destroy(e))
        from.once('close', () => { if (!from.readableEnded) req.destroy(new Error('the file stopped arriving')) })
      } else req.end(body as Buffer | string | undefined)
    })
  }
  return go()
}

async function read(res: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const c of res) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

/** One of the bridge's calls (mobile-contract.ts), as the phone makes them. [timeoutMs]: how long it may stay silent;
 *  a quick read is answered in seconds, so it doesn't hang on a worker that went quiet. */
export async function rpc(w: Worker, method: string, args: unknown[], timeoutMs = 30_000): Promise<unknown> {
  const body = JSON.stringify({ method, args })
  const res = await open(w, '/rpc', { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }, body, timeoutMs })
  const text = await read(res)
  if (res.statusCode !== 200) {
    let message = `The cloud worker refused ${method} (${res.statusCode}).`
    try { const e = JSON.parse(text); if (typeof e?.error === 'string') message = e.error } catch { /* not JSON */ }
    if (res.statusCode === 401) message = 'Your AgentShot cloud session expired. Try again.'
    throw new WorkerError(res.statusCode || 0, message)
  }
  return text ? JSON.parse(text) : null
}

/** A file of one of the person's projects, in ranges (the worker's /media); [light]: a video's light copy, to play. */
export function media(w: Worker, dir: string, rel: string, headers: Record<string, string>, method = 'GET', light = false) {
  return open(w, `/media?${new URLSearchParams({ project: dir, file: rel, ...(light ? { light: '1' } : {}) })}`, { method, headers, timeoutMs: 120_000 })
}

/** A file into the person's space: a new project, or into [dir]. Resolves to what the worker made of it. */
export async function upload(w: Worker, name: string, size: number, body: Readable, dir?: string): Promise<unknown> {
  const q = new URLSearchParams({ name, ...(dir ? { project: dir } : {}) })
  const res = await open(w, `/upload?${q}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) }, body, timeoutMs: 30 * 60_000 })
  const text = await read(res)
  if (res.statusCode !== 200) {
    let message = `The cloud worker didn’t take the file (${res.statusCode}).`
    try { const e = JSON.parse(text); if (typeof e?.error === 'string') message = e.error } catch { /* not JSON */ }
    if (res.statusCode === 401) message = 'Your AgentShot cloud session expired. Try again.'
    throw new WorkerError(res.statusCode || 0, message)
  }
  return JSON.parse(text)
}
