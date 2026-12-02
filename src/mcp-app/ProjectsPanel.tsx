// The person's projects, over the editor (as Files is): find one and switch to it, or start a new one. In the cloud
// that is everything in their AgentShot space; on a computer, the projects AgentShot opened lately.
import { useEffect, useMemo, useState } from 'react'
import { Clapperboard, Loader2, Plus, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type ProjectItem = { folder: string; title: string; openedAt?: number; thumb?: string }
export type ProjectList = { projects: ProjectItem[]; newProject: boolean }

/** When it was last opened, in words. */
export const ago = (t?: number, now = Date.now()) => {
  if (!t) return ''
  const s = Math.max(0, (now - t) / 1000)
  return s < 90 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`
}

/** The projects whose title or folder has [q] in it, whatever the case; all of them for no [q]. */
export const findProjects = (projects: ProjectItem[], q: string) => {
  const want = q.trim().toLowerCase()
  return want ? projects.filter(p => `${p.title} ${p.folder}`.toLowerCase().includes(want)) : projects
}

export function ProjectsPanel({ load, current, onOpen, onNew, onClose }: {
  load(): Promise<ProjectList>
  /** the project on screen */
  current: string
  onOpen(folder: string): Promise<void>
  /** a new project (its start screen), where the server takes files */
  onNew?(): void
  onClose(): void
}) {
  const [list, setList] = useState<ProjectList | null>(null)
  const [problem, setProblem] = useState('')
  const [q, setQ] = useState('')
  const [opening, setOpening] = useState<string | null>(null)
  useEffect(() => { load().then(setList).catch(e => setProblem(String((e as Error).message || e))) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => findProjects(list?.projects || [], q), [list, q])
  const open = async (folder: string) => {
    if (folder === current) return onClose()
    setOpening(folder)
    try { await onOpen(folder) } catch (e) { setProblem(String((e as Error).message || e)); setOpening(null) }
  }

  return (
    <div data-projects-panel role="dialog" aria-label="Your projects" className="absolute inset-0 z-40 flex flex-col gap-3 overflow-hidden rounded-xl bg-panel p-3 text-fg shadow-xl">
      <div className="flex items-center gap-2">
        <p className="flex-1 font-semibold">Your projects</p>
        {list?.newProject && onNew && <Button size="sm" variant="primary" onClick={onNew}><Plus />New project</Button>}
        <Button size="iconSm" variant="ghost" onClick={onClose} aria-label="Close"><X /></Button>
      </div>
      <label className="flex items-center gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-sm">
        <Search className="size-4 text-dim" />
        <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Find a project" aria-label="Find a project" className="min-w-0 flex-1 bg-transparent outline-none" />
      </label>
      {problem && <p role="alert" className="text-sm text-red-400">{problem}</p>}
      {!list && !problem && <p className="flex items-center gap-2 text-sm text-dim"><Loader2 className="size-4 animate-spin" />Looking for your projects…</p>}
      {list && !shown.length && <p className="text-sm text-dim">{q ? 'No project by that name.' : 'No projects yet.'}</p>}
      <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2 overflow-y-auto">
        {shown.map(p => (
          <button key={p.folder} data-project={p.folder} onClick={() => { void open(p.folder) }} disabled={!!opening}
            className={cn('group flex flex-col overflow-hidden rounded-lg border text-left transition-colors', p.folder === current ? 'border-amber' : 'border-line hover:border-dim')}>
            <div className="relative grid aspect-video place-items-center bg-black">
              {p.thumb ? <img src={p.thumb} alt="" className="size-full object-cover" /> : <Clapperboard className="size-6 text-dim" />}
              {opening === p.folder && <Loader2 className="absolute size-5 animate-spin text-amber" />}
            </div>
            <div className="px-2 py-1.5">
              <p className="truncate text-xs font-medium">{p.title}</p>
              <p className="truncate text-[10px] text-dim">{p.folder === current ? 'Open now' : ago(p.openedAt)}</p>
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}
