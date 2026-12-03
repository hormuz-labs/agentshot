// Where the editor page's files play from. The film panel asks for a file by its path in the project (as it asks the
// app for manul:// addresses); here that becomes either the file's address on the MCP server (AgentShot on this
// computer, or a hosted server), or, when the chat's frame won't load from there, a copy sent through MCP itself.
import { mediaUrl, relOf } from '../shared/editor-view'

export type Probe = 'ok' | 'refused' | 'slow'
/** Whether to send the files through MCP instead of playing them from [base]: when the frame refused the address, or
 *  when this computer's address (127.0.0.1) didn't answer (a page on the internet may not reach it, and is stopped
 *  without a word). A public address that is only slow stays: through MCP is slower still. */
export function sendThroughMcp(probe: Probe, base: string) {
  if (probe === 'ok') return false
  if (probe === 'refused') return true
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname) } catch { return true }
}

export type Address = { dir: string; url: string; at: number }
/** The address to play a project's files from: the one it had, while it is the same project and the address is under
 *  an hour old. The hosted server signs a new link (good for six hours) each time the page looks again, and a new
 *  address would make the player load the video again, black for a moment. */
export function steadyAddress(had: Address | undefined, dir: string, url: string, now = Date.now()): Address {
  return had && had.dir === dir && now - had.at < 60 * 60_000 ? had : { dir, url, at: now }
}

/** A file's copy as data, a piece at a time (the editor_media tool). */
export type Fetch = (rel: string, offset: number) => Promise<{ mime: string; size: number; base64: string }>

export class MediaSource {
  /** Play from the server's address; false once the chat refused it. */
  direct = true
  private copies = new Map<string, string>()
  private asking = new Map<string, Promise<string>>()
  private failed = new Map<string, string>()
  private listeners = new Set<() => void>()

  constructor(private where: () => { dir: string; base: string }, private fetch: Fetch) {}

  /** What the panel plays for [path] (absolute, maybe with ?v=…): an address, a data copy, or '' while it arrives. */
  url = (path: string): string => {
    if (/^(data|blob|https?):/.test(path)) return path
    const { dir, base } = this.where()
    const rel = relOf(dir, path)
    if (!rel) return ''
    if (this.direct) return mediaUrl(base, rel)
    const copy = this.copies.get(rel)
    if (copy) return copy
    void this.copy(rel)
    return ''
  }

  /** Something new arrived (a copy, or the switch to copies): the panel draws again. */
  onChange(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  /** Why a file couldn't be had, for saying so. */
  problem(path: string) { const { dir } = this.where(); const rel = relOf(dir, path); return rel ? this.failed.get(rel) : undefined }

  /** The chat won't load from the address: send everything through MCP from now on. */
  refuse() {
    if (!this.direct) return
    this.direct = false
    this.listeners.forEach(fn => fn())
  }

  /** Whether the chat's frame plays [rel] from the address: a moment's try, before the panel shows. 'refused': it
   *  said no (at once); 'slow': nothing came in time, which may be a frame blocking it without a word, or only a
   *  far-away address. */
  async probe(rel: string, ms = 6000): Promise<Probe> {
    const { base } = this.where()
    const v = document.createElement('video')
    // as the player loads it (Stage, in CORS mode): a check that passes where the player fails would keep the address
    v.muted = true; v.preload = 'metadata'; v.crossOrigin = 'anonymous'
    const got = await new Promise<Probe>(done => {
      const t = setTimeout(() => done('slow'), ms)
      v.onloadedmetadata = () => { clearTimeout(t); done('ok') }
      v.onerror = () => { clearTimeout(t); done('refused') }
      v.src = mediaUrl(base, rel)
    })
    v.removeAttribute('src'); v.load()
    return got
  }

  private copy(rel: string) {
    let going = this.asking.get(rel)
    if (going) return going
    going = (async () => {
      const parts: string[] = []
      let offset = 0, size = Infinity, mime = 'application/octet-stream'
      while (offset < size) {
        const piece = await this.fetch(rel, offset)
        const bytes = (piece.base64.length / 4) * 3 - (piece.base64.endsWith('==') ? 2 : piece.base64.endsWith('=') ? 1 : 0)
        mime = piece.mime; size = piece.size
        if (!bytes) break
        parts.push(piece.base64); offset += bytes
      }
      // the panel may add ?v=… to a clip's address: after the #, it can't spoil the data
      const url = `data:${mime};base64,${parts.join('')}#`
      this.copies.set(rel, url)
      this.failed.delete(rel)
      return url
    })()
    this.asking.set(rel, going)
    going.then(() => this.listeners.forEach(fn => fn()), e => { this.failed.set(rel, (e as Error).message); this.listeners.forEach(fn => fn()) })
      .finally(() => this.asking.delete(rel))
    return going
  }
}
