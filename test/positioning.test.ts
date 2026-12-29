import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// AgentShot edits footage, films web apps and makes motion graphics, so it calls itself a video studio everywhere it
// introduces itself. "AI video editor" stays only where people search for it: the homepage's title, the comparisons
// and the paragraph in llms.txt that says how it compares.
const read = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8')

const INTRODUCTIONS = [
  'README.md', 'ROADMAP.md', 'docs/user-manual.md', 'docs/product-tour.md',
  'package.json', 'electron-builder.yml', 'scripts/homebrew-cask.mjs',
  'src/main/agent.ts', 'src/renderer/src/views/AboutPanel.tsx',
  'plugin/src/launcher.ts', 'plugin/bin/agentshot-mcp.mjs', 'plugin/skills/edit-video/SKILL.md', 'scripts/launcher/src/main.rs',
  '.claude-plugin/marketplace.json', 'remote-mcp/src/host.ts', 'src/main/mcp.ts',
  'mobile/pubspec.yaml', 'mobile/lib/ui/settings.dart',
  'site/README.md', 'site/public/llms.txt', 'site/public/.well-known/ai-catalog.json', 'site/scripts/og.mjs',
  'site/src/layouts/Base.astro', 'site/src/pages/index.astro', 'site/src/pages/pricing.astro', 'site/src/pages/compare/index.astro',
]

describe('how AgentShot introduces itself', () => {
  it.each(INTRODUCTIONS)('%s says video studio', path => {
    expect(read(path)).toMatch(/video studio/i)
  })

  it.each(INTRODUCTIONS)('%s does not call AgentShot a video editor', path => {
    expect(read(path)).not.toMatch(/video editor you (talk to|direct)|agentic video editor|AgentShot is an? (open-source |free )?(AI )?video editor/i)
  })

  it('carries one headline on the site, the README banner and the phone', () => {
    expect(read('site/src/pages/index.astro')).toContain('<h1>Say what you want. <span class="cuts">Get the video.</span></h1>')
    for (const path of ['README.md', 'mobile/lib/ui/splash.dart', 'mobile/lib/ui/project.dart']) expect(read(path)).toContain('Say what you want. Get the video.')
    for (const path of [...INTRODUCTIONS, 'mobile/lib/ui/splash.dart', 'mobile/lib/ui/project.dart']) expect(read(path)).not.toMatch(/get cuts/i)
  })

  it('keeps the search phrase in the homepage title', () => {
    expect(read('site/src/pages/index.astro')).toMatch(/const title = '[^']*AI video editor/)
  })

  it('names all three ways in wherever there is room', () => {
    for (const path of ['README.md', 'ROADMAP.md', 'docs/user-manual.md', 'site/src/pages/index.astro', 'src/main/agent.ts'])
      expect(read(path)).toMatch(/footage, a link to (your|a) web app, or just an idea/i)
  })

  it('has no link to a README section that was renamed', () => {
    const readme = read('README.md')
    const ids = new Set([...readme.matchAll(/^#{2,3} (.+)$/gm)].map(m => m[1].toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-')))
    for (const [, id] of readme.matchAll(/<a name="([^"]+)"/g)) ids.add(id)
    for (const [, id] of readme.matchAll(/(?:href="|\]\()#([^")]+)/g)) expect(ids, `#${id}`).toContain(id)
  })
})
