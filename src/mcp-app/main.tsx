// The editor page Claude and ChatGPT show (an MCP App): AgentShot's own film panel (ChatEditor), talking to the MCP
// server through the chat (host.ts): the project from editor_view, the panel's calls through editor_call (bridge.ts),
// its files from the server's address or through editor_media (media.ts).
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { TooltipProvider } from '@/components/ui/tooltip'
import { setMediaResolver } from '@/lib/utils'
import { Host, type ToolResult } from './host'
import { makeBridge } from './bridge'
import { MediaSource, sendThroughMcp, steadyAddress, type Address } from './media'
import { ChatEditor, type Chat } from './ChatEditor'
import { mediaUrl, relOf, type EditorView, type StartView } from '../shared/editor-view'
import { StartScreen } from './StartScreen'
import type { ProjectList } from './ProjectsPanel'
import { sendFile, uploadTarget, type Sent } from './upload'
import type { Project } from '../shared/types'

const host = new Host(m => window.parent.postMessage(m, '*'))
window.addEventListener('message', e => { if (e.source === window.parent) host.receive(e.data) })

const textOf = (r: ToolResult) => r.content?.map(c => c.text || '').join('\n').trim()
let view: EditorView | undefined
/** where the project's files play from, kept steady (a new address reloads the video) */
let address: Address | undefined
/** no projects yet: the start screen */
let starting: StartView | undefined
const viewListeners = new Set<() => void>()
const projectListeners = new Set<(p: Project) => void>()
let shown = ''
function take(v: EditorView | StartView) {
  if ('start' in v) { starting = v; viewListeners.forEach(fn => fn()); return }
  starting = undefined
  view = v
  address = steadyAddress(address, v.project.dir, v.media)
  viewListeners.forEach(fn => fn())
  const now = JSON.stringify(v.project)
  if (now !== shown) { shown = now; projectListeners.forEach(fn => fn(v.project)) }
}

async function tool(name: string, args: Record<string, unknown> = {}) {
  const r = await host.callTool(name, { ...(view ? { project: view.folder } : {}), ...args })
  if (r.isError) throw new Error(textOf(r) || 'AgentShot couldn’t do that.')
  return r
}
let looking: Promise<void> | undefined
/** Look at the project again (after a change here, and every few seconds: the chat's agent edits it too). */
function refresh() {
  looking ??= tool('editor_view').then(r => { if (r.structuredContent) take(r.structuredContent as EditorView | StartView) }).catch(() => {}).finally(() => { looking = undefined })
  return looking
}

window.agentshot = makeBridge(async (method, args) => (await tool('editor_call', { method, args })).structuredContent?.value, {
  onChange: fn => { projectListeners.add(fn); return () => { projectListeners.delete(fn) } },
  changed: () => { void refresh() },
}) as typeof window.agentshot

const media = new MediaSource(
  () => ({ dir: view!.project.dir, base: address!.url }),
  async (rel, offset) => (await tool('editor_media', { src: rel, offset })).structuredContent as { mime: string; size: number; base64: string },
)
setMediaResolver(media.url)

function paint(ctx: Record<string, any>) {
  document.documentElement.classList.toggle('dark', ctx.theme !== 'light')
  document.body.dataset.mode = ctx.displayMode || 'inline'
}

/** A file the user chose, into their space (into the open project, or as a new one); the model hears of it. */
/** [into]: a project's folder; null for a new project; left out, the one on screen. */
async function send(file: File, progress: (done: number) => void, target?: string | null): Promise<Sent> {
  const into = uploadTarget(target, view?.folder)
  const sent = await sendFile((name, args) => host.callTool(name, args || {}).then(r => { if (r.isError) throw new Error(textOf(r) || 'AgentShot couldn’t take the file.'); return r }), file, into, progress)
  void host.request('ui/update-model-context', { content: [{ type: 'text', text: into ? `In the AgentShot editor the user added ${file.name} to project "${sent.folder}".` : `In the AgentShot editor the user brought in ${file.name}: it is the new project "${sent.folder}".` }] }).catch(() => {})
  return sent
}

/** Whether the chat says it can show the editor beside the conversation. One that says nothing keeps it where it is
 *  (Claude on the web: its own expand button does it). */
const canFill = (ctx: Record<string, any>) => Array.isArray(ctx.availableDisplayModes) && ctx.availableDisplayModes.includes('fullscreen')

/** The editor on another of the person's projects; the chat's model hears of it (its tools default to the newest). */
async function openProject(folder: string) {
  const r = await tool('editor_view', { project: folder, open: true })
  if (!r.structuredContent || 'start' in r.structuredContent) throw new Error('AgentShot couldn’t open that project.')
  take(r.structuredContent as EditorView)
  void host.request('ui/update-model-context', { content: [{ type: 'text', text: `The user switched AgentShot's editor to project "${folder}": use project "${folder}" in tool calls about what they are looking at.` }] }).catch(() => {})
}
/** a new project: the start screen, to bring files in (set by App) */
let startNew: () => void = () => {}

/** Readable name for the chat host showing the editor (Claude, ChatGPT, or generic). */
const hostLabel = (name?: string) => (/chatgpt|openai/i.test(name || '') ? 'ChatGPT' : /claude/i.test(name || '') ? 'Claude' : 'The chat')

/** Signed browser download for a project file when running against the hosted cloud server. */
function downloadProjectFile(absPath: string) {
  if (!view || !address) return
  const rel = relOf(view.project.dir, absPath)
  if (!rel) return
  const url = `${mediaUrl(address.url, rel)}?download=1`
  const name = rel.split('/').pop()
  void host.openLink(url, name)
}

const chat = (ctx: Record<string, any>, frame: number): Chat => ({
  frame,
  assistant: hostLabel(host.hostInfo?.name),
  projects: async () => (await tool('editor_projects')).structuredContent as ProjectList,
  openProject,
  ...(view?.upload ? { newProject: () => startNew(), download: downloadProjectFile } : {}),
  ...(view?.upload ? { upload: (file: File, progress: (done: number) => void) => send(file, progress) } : {}),
  async say(text, still) {
    const words = { type: 'text', text }
    const picture = still?.startsWith('data:') ? { type: 'image', mimeType: still.slice(5, still.indexOf(';')), data: still.slice(still.indexOf(',') + 1) } : undefined
    try { await host.request('ui/message', { role: 'user', content: picture ? [words, picture] : [words] }) }
    catch (e) { if (!picture) throw e; await host.request('ui/message', { role: 'user', content: [words] }) } // a chat that takes no pictures
  },
  note(text) { void host.request('ui/update-model-context', { content: [{ type: 'text', text }] }).catch(() => {}) },
  // the height the chat gives the page where it sits in the conversation, when it says
  room: Number(ctx.containerDimensions?.maxHeight ?? ctx.containerDimensions?.height) || undefined,
  ...(canFill(ctx) ? {
    fullscreen: {
      on: ctx.displayMode === 'fullscreen',
      toggle: () => { void host.request('ui/request-display-mode', { mode: ctx.displayMode === 'fullscreen' ? 'inline' : 'fullscreen' }).then(r => { host.context.displayMode = r?.mode; contextChanged() }).catch(() => {}) },
    },
  } : {}),
})
const contextListeners = new Set<() => void>()
const contextChanged = () => { paint(host.context); contextListeners.forEach(fn => fn()) }

function App() {
  const [v, setV] = useState(view)
  const [ready, setReady] = useState(false)
  const [, setCtx] = useState(0)
  const [mediaVersion, setMediaVersion] = useState(0)
  const [problem, setProblem] = useState('')
  const [start, setStart] = useState(starting)
  // how tall the chat made the frame: the card fits in it
  const [frame, setFrame] = useState(window.innerHeight)
  useEffect(() => { const on = () => setFrame(window.innerHeight); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on) }, [])
  // a new project asked for from the editor: its start screen, with a way back
  const [fresh, setFresh] = useState(false)
  useEffect(() => { startNew = () => setFresh(true) }, [])
  useEffect(() => { const fn = () => { setV(view); setStart(starting) }; viewListeners.add(fn); return () => { viewListeners.delete(fn) } }, [])
  useEffect(() => { const fn = () => setCtx(n => n + 1); contextListeners.add(fn); return () => { contextListeners.delete(fn) } }, [])
  useEffect(() => media.onChange(() => setMediaVersion(n => n + 1)), [])
  useEffect(() => {
    const fail = (r: ToolResult) => { if (r.isError) setProblem(textOf(r) || 'AgentShot couldn’t open the editor.') }
    host.on('ui/notifications/tool-result', fail)
  }, [])
  // first sight of the project: does this chat play from the server's address, or do the files come through MCP?
  useEffect(() => {
    if (!v || ready) return
    const cur = v.project.versions.find(x => x.id === v.project.current)
    const rel = cur ? v.project.proxies?.[cur.dry || cur.path] || cur.dry || cur.path : undefined
    void (async () => { if (!rel || sendThroughMcp(await media.probe(rel), v.media)) media.refuse(); setReady(true) })()
  }, [v, ready])
  if (start || fresh) return <div className="p-3"><StartScreen fill={host.context.displayMode === 'fullscreen'} send={(file, progress, into) => send(file, progress, into ?? null)}
    onBack={fresh && v ? () => setFresh(false) : undefined}
    onDone={async sent => { await openProject(sent.folder); setFresh(false) }} /></div>
  if (problem && !v) return <p className="p-6 text-sm text-dim">{problem}</p>
  if (!v || !ready) return <p className="flex h-40 items-center justify-center text-sm text-dim">Opening AgentShot…</p>
  // a project of its own each: switching starts the editor afresh on it
  return <ChatEditor key={v.project.dir} initial={v.project} folder={v.folder} chat={chat(host.context, frame)} mediaVersion={mediaVersion} />
}

host.on('ui/notifications/tool-result', (r: ToolResult) => {
  if (r.isError || !r.structuredContent) return
  const v = r.structuredContent as EditorView | StartView
  take(v)
  // the chat hands a card the result it opened with, also when it draws it again (reloading it, moving it beside the
  // conversation) after the user switched project in it. A switch, or the model opening the editor on a project, makes
  // that project the newest: so the card shows the newest, not the one in its result.
  if (!('start' in v && v.start)) {
    void host.callTool('editor_view', {}).then(r => {
      const now = r.structuredContent as EditorView | StartView | undefined
      if (!r.isError && now && !('start' in now && now.start) && (now as EditorView).folder !== view?.folder) take(now)
    }).catch(() => {})
  }
  // just opened (not an old card drawn again): beside the chat, where the chat can put it
  const ctx = host.context
  // (two minutes: the call, then the chat loading the page; a card drawn again from the history is far older)
  if (v.openedAt && Date.now() - v.openedAt < 120_000 && ctx.displayMode !== 'fullscreen' && canFill(ctx)) {
    void host.request('ui/request-display-mode', { mode: 'fullscreen' }).then(m => { host.context.displayMode = m?.mode; contextChanged() }).catch(() => {})
  }
})
host.on('ui/notifications/host-context-changed', contextChanged)
// inline, the chat sizes its frame to the page
// inline, the chat sizes its frame to the page; the card asks for its height (it fits in less: see ChatEditor)
const askSize = () => {
  if (document.body.dataset.mode === 'fullscreen') return
  host.notify('ui/notifications/size-changed', { height: Number(document.body.dataset.want) || Math.ceil(document.documentElement.scrollHeight) })
}
new ResizeObserver(askSize).observe(document.body)
// the card asking for more than it has: its size doesn't change by that, so ask now
new MutationObserver(askSize).observe(document.body, { attributes: true, attributeFilter: ['data-want'] })
setInterval(() => { if (view && document.visibilityState === 'visible') void refresh() }, 2500)

createRoot(document.getElementById('root')!).render(<StrictMode><TooltipProvider><App /></TooltipProvider></StrictMode>)
void host.connect({ name: 'AgentShot editor', version: '2' }, { availableDisplayModes: ['inline', 'fullscreen'] }).then(() => {
  contextChanged()
  // shown some other way than with open_editor's result (the chat reloaded it): ask for the project
  setTimeout(() => { if (!view) void refresh() }, 1500)
})
