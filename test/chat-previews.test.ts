// Light copies of film files for the editor page inside a chat, when the chat's frame won't load video from this
// computer and the page gets the file through MCP instead (src/main/chat-previews.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ChatPreviews, SCALE, isVideo } from '../src/main/chat-previews'
import { execFileSync } from 'node:child_process'
import { FFMPEG, FFPROBE } from '../src/main/media'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const folder = () => { const d = mkdtempSync(join(tmpdir(), 'chat-previews-')); dirs.push(d); return d }
const never = new AbortController().signal

function setup() {
  const project = folder(), cache = folder()
  writeFileSync(join(project, 'talk.mov'), 'film')
  const run = vi.fn(async (args: string[]) => { writeFileSync(args[args.length - 1], 'light') })
  return { project, cache, run, previews: new ChatPreviews(cache, run) }
}

describe('light copies for the chat', () => {
  it('makes a small H.264 copy that starts playing at once, in its own cache', async () => {
    const { project, cache, run, previews } = setup()
    const out = await previews.get(project, 'talk.mov', never)
    expect(out.startsWith(cache)).toBe(true)
    const args = run.mock.calls[0][0]
    expect(args).toEqual(expect.arrayContaining(['-i', join(project, 'talk.mov'), '-c:v', 'libx264', '-movflags', '+faststart']))
    expect(args.join(' ')).toMatch(/scale=/)
    expect(args.at(-1)).not.toBe(out) // written aside, then moved in: never a half-made copy
  })

  it('makes it once, even when asked twice at the same time', async () => {
    const { project, run, previews } = setup()
    const [a, b] = await Promise.all([previews.get(project, 'talk.mov', never), previews.get(project, 'talk.mov', never)])
    expect(a).toBe(b)
    await previews.get(project, 'talk.mov', never)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('makes a new one when the file changes', async () => {
    const { project, run, previews } = setup()
    const a = await previews.get(project, 'talk.mov', never)
    writeFileSync(join(project, 'talk.mov'), 'a longer film'); utimesSync(join(project, 'talk.mov'), new Date(), new Date(Date.now() + 5000))
    const b = await previews.get(project, 'talk.mov', never)
    expect(b).not.toBe(a)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('tries again after a failure', async () => {
    const { project, run, previews } = setup()
    run.mockRejectedValueOnce(new Error('ffmpeg broke'))
    await expect(previews.get(project, 'talk.mov', never)).rejects.toThrow('ffmpeg broke')
    await expect(previews.get(project, 'talk.mov', never)).resolves.toBeTruthy()
  })
})

describe('a light copy, for real', () => {
  it('keeps a tall phone video under the rate a cloud worker’s files reach a chat at: 960 on the long side, about 1.5 Mbit/s at most', async () => {
    const ffmpeg = FFMPEG, ffprobe = FFPROBE
    const project = folder(), cache = folder()
    // a busy 1080×1920 phone video at about 6 Mbit/s: what stuttered
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=30:d=4', '-f', 'lavfi', '-i', 'sine=d=4', '-c:v', 'libx264', '-b:v', '6M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(project, 'reel.mp4')])
    const previews = new ChatPreviews(cache, async (args, signal) => { execFileSync(ffmpeg, args, { signal }) })
    const out = await previews.get(project, 'reel.mp4', never)
    const [w, h] = execFileSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).toString().trim().split(',').map(Number)
    expect(Math.max(w, h)).toBe(960)
    expect(w / h).toBeCloseTo(1080 / 1920, 2)
    const rate = Number(execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=bit_rate', '-of', 'csv=p=0', out]).toString())
    expect(rate).toBeLessThan(1_800_000)
  }, 60_000)

  it('leaves a small or wide one as wide as it is, at most 960', () => {
    expect(SCALE).toContain("min(960,iw)")
    expect(SCALE).toContain("min(960,ih)")
    expect(isVideo('media/a.MOV')).toBe(true)
    expect(isVideo('thumb.jpg')).toBe(false)
    expect(isVideo('media/song.mp3')).toBe(false)
  })
})
