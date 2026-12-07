// The tools AgentShot in Claude and ChatGPT offers (remote-mcp), as a cloud worker lists them: kept in remote-mcp/tools.json,
// so a chat gets them at once, without waiting for a worker to be leased and to open the person's space (Claude gives
// up on a tool list after a few seconds). Made here from the app's own code; this fails when the copy is out of date.
// Make it again: UPDATE_TOOLS=1 npx vitest run test/remote-mcp-tools.test.ts
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { toolList, type Editor } from '../src/main/mcp'
import { startAgent } from '../src/main/agent'
import { Memory } from '../src/main/memory'
import { Skills } from '../src/main/skills'
import { guidesOf, readGuide } from '../src/main/guides'

const root = resolve(__dirname, '..')
const FILE = join(root, 'remote-mcp', 'tools.json')

/** The tool list a cloud worker gives (outside:tools): the app's tools, the editor's, and the guides it ships with. */
async function workerTools() {
  const dir = mkdtempSync(join(tmpdir(), 'remote-mcp-tools-'))
  const a = await startAgent({ dbPath: join(dir, 'agent.sqlite'), bridge: { project: () => undefined } as never, memory: new Memory(join(dir, 'memory')),
    skills: new Skills({ bundled: join(dir, 'none'), profiles: join(dir, 'profiles') }), browserPrompt: () => 'browser', onEvent: () => {} })
  try {
    // the guides AgentShot comes with: never a person's own (a list for everyone must hold nobody's)
    const skills = new Skills({ bundled: join(root, 'resources', 'skills'), profiles: join(dir, 'p') })
    const editor: Editor = {
      tools: a.outside.tools, call: async () => ({ content: [] }), projects: () => [], addFiles: async () => [],
      snapshot: () => undefined, page: () => '', preview: async () => '', invoke: async () => null,
      guides: () => guidesOf(skills.enabled()), guide: (id, file) => readGuide(skills.enabled(), id, file),
    }
    return JSON.parse(JSON.stringify(toolList(editor, true)))
  } finally { await a.shutdown() }
}

describe('the tools remote-mcp offers at once', () => {
  it('are the ones a cloud worker lists, as the app’s code has them now', async () => {
    const now = await workerTools()
    if (process.env.UPDATE_TOOLS) writeFileSync(FILE, JSON.stringify(now, null, 1) + '\n')
    const kept = JSON.parse(readFileSync(FILE, 'utf8'))
    expect(kept, 'remote-mcp/tools.json is out of date: UPDATE_TOOLS=1 npx vitest run test/remote-mcp-tools.test.ts').toEqual(now)
  }, 60_000)

  it('hold the editor, the guides and the tools that edit, and nothing of a computer’s (add_files)', async () => {
    const names = JSON.parse(readFileSync(FILE, 'utf8')).map((t: { name: string }) => t.name)
    for (const n of ['projects', 'read_guide', 'open_editor', 'editor_view', 'editor_call', 'project_state', 'edit_timeline', 'propose_version', 'export_video']) expect(names, n).toContain(n)
    expect(names).not.toContain('add_files')
  })
})
