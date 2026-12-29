import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = (file: string) => readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n')
const readme = read('README.md')

/** Every link and picture in a page: markdown's and HTML's, without code blocks. */
const targets = (text: string) => {
  const prose = text.replace(/```[\s\S]*?```/g, '')
  return [...prose.matchAll(/\]\(([^)\s]+)\)/g), ...prose.matchAll(/(?:href|src|srcset)="([^"]+)"/g)].map(m => m[1])
}
/** The anchors GitHub gives a page's headings. */
const anchors = (text: string) => [...text.replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6} (.+)$/gm)]
  .map(([, h]) => h.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-'))

describe.each(['README.md', 'docs/how-it-works.md', 'docs/user-manual.md'])('%s', file => {
  it('links only to files, pictures and headings that exist', () => {
    const broken = targets(read(file)).filter(t => !/^(https?:|mailto:)/.test(t)).filter(t => {
      const [path, hash] = t.split('#')
      const to = path ? posix.normalize(posix.join(posix.dirname(file), path)) : file
      return !existsSync(join(root, to)) || (!!hash && !anchors(read(to)).includes(hash))
    })
    expect(broken).toEqual([])
  })
})

describe('the README', () => {
  // It was cut to 231 lines in October 2026 and was back at 381 by December, a section per feature.
  it('stays short: a new feature is described in docs/user-manual.md or docs/how-it-works.md', () => {
    expect(readme.split('\n').length).toBeLessThanOrEqual(160)
    expect(readme.match(/^## /gm)!.length).toBeLessThanOrEqual(7)
  })
  it('says what it is, then how to get it, then shows it, before the first heading', () => {
    const top = readme.slice(0, readme.indexOf('\n## '))
    const order = ['The video studio you talk to', 'AgentShot-arm64.dmg', 'AgentShot-windows-x64-Setup.exe', 'docs/readme-film.webp'].map(x => top.indexOf(x))
    expect(order.every(i => i >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })
  it('names each way to bring a model that the app offers', () => {
    const app = read('src/renderer/src/views/OwnProviders.tsx')
    expect(app).toContain('Sign in with your Claude plan')
    expect(app).toContain('Sign in with your ChatGPT plan')
    for (const way of ['Claude or ChatGPT plan', 'API key', 'credits']) expect(readme).toContain(way)
  })
  it('describes every picture that says something', () => {
    const silent = [...readme.matchAll(/<img [^>]*>/g)].map(m => m[0]).filter(i => !/alt="[^"]+"/.test(i))
    expect(silent).toEqual([expect.stringContaining('build/icons/')]) // the icon, beside the name it would repeat
  })
})
