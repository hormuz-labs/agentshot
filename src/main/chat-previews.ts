// Light copies of film files for AgentShot's editor inside a chat (src/mcp-app). A chat's frame may refuse video from
// this computer; the page then gets the file through MCP itself (src/main/mcp.ts, editor_media); and a cloud worker's
// files reach the chat a long way round (the worker, the mesh, remote-mcp), at a few Mbit/s a stream, less than a
// phone video's own rate, so it stutters. So: small, at most 960 on the long side, H.264 and AAC, its rate capped well
// under that, ready to play from the first bytes. A preview only: renders and exports use the file itself. Kept in their own cache, outside every
// project, and named after the file's path, size and time, so a changed file gets a new copy.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Runs ffmpeg with these arguments (the last is the file it writes). */
export type Run = (args: string[], signal: AbortSignal) => Promise<void>

/** The long side at most 960, the other in proportion (even). */
export const SCALE = "scale='if(gte(iw,ih),min(960,iw),-2)':'if(gte(iw,ih),-2,min(960,ih))':flags=bicubic"
/** How the copies are made: in their names, so a change makes new ones. */
const LOOK = 'v2-960long-1500k'

/** Files a light copy is made of: video. (Pictures and sound are small already.) */
export const isVideo = (rel: string) => /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(rel)

export class ChatPreviews {
  private making = new Map<string, Promise<string>>()
  constructor(private cache: string, private run: Run) {}

  async get(dir: string, rel: string, signal: AbortSignal): Promise<string> {
    const src = join(dir, rel)
    const s = await stat(src)
    const out = join(this.cache, `${createHash('sha256').update(`${LOOK}\0${src}\0${s.size}\0${s.mtimeMs}`).digest('hex').slice(0, 32)}.mp4`)
    if (existsSync(out)) return out
    const going = this.making.get(out)
    if (going) return going
    const made = this.make(src, out, signal).finally(() => this.making.delete(out))
    this.making.set(out, made)
    return made
  }

  private async make(src: string, out: string, signal: AbortSignal) {
    await mkdir(this.cache, { recursive: true })
    const part = `${out}.${randomUUID()}.part.mp4`
    try {
      await this.run(['-y', '-v', 'error', '-i', src, '-map', '0:v:0?', '-map', '0:a:0?',
        '-vf', `${SCALE},format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-maxrate', '1500k', '-bufsize', '3000k',
        '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', part], signal)
      await rename(part, out)
      return out
    } catch (e) { await rm(part, { force: true }); throw e }
  }
}
