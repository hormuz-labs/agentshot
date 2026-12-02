// AgentShot's skills as guides for agents outside the app (Claude Code, the Claude app, Claude.ai, ChatGPT): the same
// SKILL.md files AgentShot's own agent reads, served by its MCP server (src/main/guides.ts).
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Skills } from '../src/main/skills'
import { guidesOf, readGuide, APP_ONLY } from '../src/main/guides'

const bundled = resolve(__dirname, '..', 'resources', 'skills')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
function skills(own?: (dir: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'guides-')); dirs.push(root)
  const ownDir = join(root, 'own'); mkdirSync(ownDir)
  own?.(ownDir)
  return new Skills({ bundled, profiles: join(root, 'profiles'), own: ownDir })
}

describe('the guides an outside agent gets', () => {
  it('are AgentShot’s skills, but not those that need what only the app has (its browser, demo and walkthrough filming)', () => {
    const ids = guidesOf(skills().enabled()).map(g => g.id)
    for (const id of ['video-editing', 'short-form', 'talking-head', 'promos-and-montages', 'motion-design', 'music-generation', 'voiceover', 'cleanup-and-repair', 'tutorials']) expect(ids, id).toContain(id)
    for (const id of APP_ONLY) expect(ids, id).not.toContain(id)
    expect(APP_ONLY).toEqual(['browser-skill', 'product-walkthrough', 'demo-editor'])
  })

  it('include the user’s own skills, marked theirs, and only those switched on', () => {
    const s = skills()
    s.saveOwn({ name: 'Our house style', description: 'Captions in yellow, no music under speech.', body: 'Always yellow captions.' })
    const guides = guidesOf(s.enabled())
    expect(guides.find(g => g.id === 'our-house-style')).toMatchObject({ own: true, description: 'Captions in yellow, no music under speech.' })
    s.setEnabled('short-form', false)
    expect(guidesOf(s.enabled()).map(g => g.id)).not.toContain('short-form')
  })
})

describe('reading a guide', () => {
  it('is its instructions, without the frontmatter, after a note on what differs outside the app', () => {
    const text = readGuide(skills().enabled(), 'short-form')
    expect(text).toMatch(/^Written for AgentShot’s own agent/)
    expect(text).toMatch(/ask_user.*ask the user in the chat/)
    expect(text).not.toMatch(/^---$/m)
    expect(text).toContain('Reels')
  })

  it('reads a file a guide names, from that guide’s own folder', () => {
    const text = readGuide(skills().enabled(), 'video-editing', 'references/craft.md')
    expect(text.length).toBeGreaterThan(200)
    expect(text).not.toMatch(/^Written for AgentShot’s own agent/) // the note comes with the guide itself
  })

  it('refuses another folder, a file that isn’t there, a guide that isn’t one, and the app-only ones', () => {
    const on = skills().enabled()
    for (const [id, file] of [['video-editing', '../short-form/SKILL.md'], ['video-editing', '/etc/passwd'], ['video-editing', 'references/nope.md'], ['video-editing', 'references\\craft.md'], ['video-editing', 'SKILL.md.bak']] as const) {
      expect(() => readGuide(on, id, file), file).toThrow()
    }
    expect(() => readGuide(on, 'nope')).toThrow(/No guide called "nope"/)
    expect(() => readGuide(on, 'browser-skill')).toThrow(/only inside the AgentShot app/)
  })
})
