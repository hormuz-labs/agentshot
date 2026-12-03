// AgentShot's skills as guides for agents outside the app (Claude Code, the Claude app, Codex, Claude.ai and ChatGPT
// through the hosted server). Each holds how a kind of work is done well (pacing a Reel, cutting speech, a title card
// that renders right…); AgentShot's own agent reads them before such work, and an outside agent should too. They are the
// same files (resources/skills, and the person's own skills), served by the MCP server with read_guide (src/main/mcp.ts),
// so there is one copy, always the one of the AgentShot that does the work.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { Skill } from './skills'

/** Skills built on what only the app has (its browser; demo and walkthrough filming, whose tools ask with cards). */
export const APP_ONLY = ['browser-skill', 'product-walkthrough', 'demo-editor']

export type Guide = { id: string; description: string; own?: boolean }

/** The guides from the skills switched on: the app-only ones left out. */
export function guidesOf(enabled: Skill[]): Guide[] {
  return enabled.filter(k => !APP_ONLY.includes(k.id)).map(k => ({ id: k.id, description: k.description.replace(/\s+/g, ' ').trim(), ...(k.own ? { own: true } : {}) }))
}

// The guides speak to AgentShot's own agent; this says what differs for one outside it, instead of changing them.
const NOTE = 'Written for AgentShot’s own agent; outside the app: where it says ask_user, ask the user in the chat (list the ' +
  'options); suggest_next, suggest next steps at the end of your reply; read a file it names with read_guide (name and file). ' +
  'If you don’t have a local file write/edit tool (e.g. from the web): replace a motion clip by calling create_clip again with ' +
  'the same id (then rerender_timeline if it is on the timeline), and for captions use create_clip (overlay: true) + overlay_clip ' +
  'for styled word-by-word captions or export_video (captions: "burn" or "srt") for transcript captions. ' +
  'Any other tool it names that you don’t have isn’t available here: do that part another way, or ask the user to do it in the AgentShot app.\n\n'

/** A guide's instructions, or one of the files it names (in its own folder): plain Markdown. */
export function readGuide(enabled: Skill[], id: string, file?: string): string {
  if (APP_ONLY.includes(id)) throw new Error(`"${id}" works only inside the AgentShot app.`)
  const skill = enabled.find(k => k.id === id)
  if (!skill) throw new Error(`No guide called "${id}". The guides: ${guidesOf(enabled).map(g => g.id).join(', ')}.`)
  const dir = dirname(skill.path)
  if (!file) return NOTE + readFileSync(skill.path, 'utf8').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n+/, '')
  // a file of this guide's, by its path in the guide's folder: Markdown, and nothing outside it
  if (isAbsolute(file) || file.includes('\\') || !/^[\w.-]+(\/[\w.-]+)*\.md$/.test(file) || file.split('/').includes('..')) throw new Error(`"${file}" isn't a file of the ${id} guide.`)
  const path = join(dir, file)
  if (!existsSync(path)) throw new Error(`The ${id} guide has no file "${file}".`)
  const within = relative(realpathSync(dir), realpathSync(path))
  if (!within || within.startsWith('..') || isAbsolute(within) || within.split(sep).includes('..')) throw new Error(`"${file}" isn't a file of the ${id} guide.`)
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
}
