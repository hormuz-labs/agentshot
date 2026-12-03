// AgentShot's editor inside Claude or ChatGPT: the app's own film panel (FilmPanel, as beside AgentShot's chat in the
// app), under a header of its own (versions, undo, history, files, export). The chat it sits in is the agent: a note,
// a box or a range is asked there, as the user's message, and what the user does by hand is told to its model.
import { useEffect, useRef, useState } from 'react'
import { ChevronsUpDown, FilePlus2, FolderOpen, Images, Loader2, Maximize2, Minimize2, Pause, Play, Plus, Redo2, Undo2, Upload } from 'lucide-react'
import { FilmPanel, useFilm } from '@/views/FilmPanel'
import { ExportDialog } from '@/views/ExportDialog'
import { FootagePanel } from '@/views/FootagePanel'
import { HistoryButton } from '@/components/HistoryButton'
import { InlineAsk } from '@/components/InlineAsk'
import { Button } from '@/components/ui/button'
import { Tip } from '@/components/ui/tooltip'
import { Kbd } from '@/components/ui/kbd'
import { cn, timecode } from '@/lib/utils'
import { clearAttached, useAttached } from '@/lib/attach'
import { voiceoverName } from '../shared/voiceover'
import type { Anchor, Project } from '../shared/types'
import logo from './logo.png'
import { ProjectsPanel, type ProjectList } from './ProjectsPanel'

/** How tall the card in the conversation asks to be (it fits in less, when that is what the chat gives). */
export const CARD_HEIGHT = 480

const clean = (e: unknown) => String((e as Error)?.message ?? e)

export type Chat = {
  /** Put the user's words (and maybe a still of the picture) into the chat, as their message. */
  say(text: string, still?: string): Promise<void>
  /** Tell the model what the user did here, quietly, for its next answer. */
  note(text: string): void
  /** Send a file the user chose into this project (AgentShot in the cloud only). */
  upload?(file: File, progress: (done: number) => void): Promise<{ folder: string; title?: string }>
  /** Download a project file (e.g. an exported MP4 or .srt) to the user's device (AgentShot in the cloud only). */
  download?(absPath: string): void
  /** Who is hosting the editor (e.g. "Claude", "ChatGPT", or "The chat"). */
  assistant?: string
  /** Ask the chat for the editor to fill the window (or back), when it can. */
  fullscreen?: { on: boolean; toggle(): void }
  /** How tall the page may be where it sits in the conversation, when the chat says. */
  room?: number
  /** How tall the chat made the page's frame: the card fits in it, whatever it asked for. */
  frame?: number
  /** The person's projects, to switch to one; a new one (where the server takes files). */
  projects?(): Promise<ProjectList>
  openProject?(folder: string): Promise<void>
  newProject?(): void
}

export function ChatEditor({ initial, folder, chat, mediaVersion }: { initial: Project; folder: string; chat: Chat; mediaVersion: number }) {
  const [p, setP] = useState(initial)
  const [problem, setProblem] = useState('')
  const fail = (e: unknown) => setProblem(clean(e))
  const assistant = chat.assistant || 'The chat'
  const attached = useAttached(p.dir)
  // What the chat's model knows of the editor, given with the user's next message: what is selected (so "this" in the
  // chat means it), any files attached from Files, and the last thing done here. The chat keeps one such note from the
  // page, so all of them go each time.
  const told = useRef<{ selected?: string; attached?: string[]; last?: string }>({})
  const tell = (change: { selected?: string | null; attached?: string[]; last?: string }) => {
    if (change.selected !== undefined) told.current.selected = change.selected ?? undefined
    if (change.attached !== undefined) told.current.attached = change.attached
    if (change.last) told.current.last = change.last
    const { selected, attached: files, last } = told.current
    chat.note([
      `The user has AgentShot's editor open beside this chat, on project "${folder}".`,
      selected ? `Selected in it now: ${selected}. When the user says "this", "here" or "that part", they mean it.` : 'Nothing is selected in it now.',
      ...(files?.length ? [`Files attached from the Files panel for the next request: ${files.join(', ')}.`] : []),
      ...(last ? [`Last done in it: ${last}`] : []),
    ].join('\n'))
  }
  const film = useFilm({
    p, setP, fail, mediaVersion,
    onEdited: edits => tell({ last: `changed the edit by hand (${edits.map(e => e.op).join(', ')}); it isn't rendered yet.` }),
    onSaved: () => tell({ last: 'saved the edit as a new version.' }),
    onDecided: (accept, title) => tell({ last: accept ? `kept the proposed cut "${title}"; it's the current version now.` : `sent back the proposed cut "${title}"; the version they had stays.` }),
  })
  const { stage, time, duration, recordingVoiceover, proposal, onScreen, edited } = film
  const [anchor, setAnchor] = useState<Anchor | undefined>()
  const [inline, setInline] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [footage, setFootage] = useState(false)
  const [projectsOpen, setProjectsOpen] = useState(false)
  // what the ask at the selection is about, when it isn't the film's time (a voiceover to talk about)
  const [about, setAbout] = useState<string | undefined>()
  const picker = useRef<HTMLInputElement>(null)
  const [sending, setSending] = useState<{ name: string; done: number } | null>(null)

  useEffect(() => window.agentshot.project.onChange(np => { if (np.dir === p.dir) setP(np) }), [p.dir])
  useEffect(() => { if (!anchor) { setInline(false); setAbout(undefined) } }, [anchor])
  const anchorLabel = about ? `voiceover ${about}` : anchor && `${timecode(anchor.t0)}${anchor.t1 != null ? `–${timecode(anchor.t1)}` : ''}${anchor.box ? ' · box' : ''}`
  // a selection made (a range, a box, a note's moment, a clip's element, a voiceover): the chat's model hears of it, and
  // the editor says so; let go of, the model hears that too
  const selection = !inline || !anchor ? undefined
    : about ? `the voiceover ${about}`
    : anchor.clip ? `the element "${anchor.clip.element ?? 'the whole clip'}" of the motion clip "${anchor.clip.id}", at ${timecode(anchor.t0)} (film time ${anchor.t0.toFixed(2)} s)`
    : `${anchor.t1 != null ? `the part of the film from ${timecode(anchor.t0)} to ${timecode(anchor.t1)} (film time ${anchor.t0.toFixed(2)}–${anchor.t1.toFixed(2)} s)` : `the moment ${timecode(anchor.t0)} (film time ${anchor.t0.toFixed(2)} s)`}` +
      `${anchor.box ? `, in a box on the picture (x ${anchor.box.x.toFixed(3)}, y ${anchor.box.y.toFixed(3)}, width ${anchor.box.w.toFixed(3)}, height ${anchor.box.h.toFixed(3)} of the frame)` : ''}` +
      `, on ${onScreen === proposal ? 'the proposed cut' : 'the current version'} "${onScreen.title}"`
  const hadSelection = useRef(false)
  useEffect(() => {
    if (!selection && !hadSelection.current) return
    hadSelection.current = !!selection
    tell({ selected: selection ?? null })
    if (selection) film.setNotice(`${assistant} knows what you selected (${anchorLabel}). Tell it what to change in the chat, or type it here.`)
    else film.setNotice(n => (n.includes('knows what you selected') ? '' : n))
  }, [selection]) // eslint-disable-line react-hooks/exhaustive-deps
  const hadAttached = useRef(false)
  useEffect(() => {
    if (!attached.length && !hadAttached.current) return
    hadAttached.current = attached.length > 0
    tell({ attached })
    if (attached.length) film.setNotice(`${assistant} knows you attached ${attached.map(f => f.split('/').pop()).join(', ')}.`)
    else film.setNotice(n => (n.includes('knows you attached') ? '' : n))
  }, [attached]) // eslint-disable-line react-hooks/exhaustive-deps
  // another version on screen, or a cut to decide on: the face camera and framing tools close
  useEffect(() => { film.setCameraMode(null); film.setVideoEditing(false) }, [p.current, !!proposal]) // eslint-disable-line react-hooks/exhaustive-deps

  const noteHere = () => { stage.current?.video?.pause(); setAnchor(a => (a?.t1 != null ? a : { t0: time })); setInline(true) }

  /** The user's words from here go to the chat, which is the agent: where they point, and a still of a box. */
  const send = async (text: string) => {
    const a = anchor
    const still = a?.box ? stage.current?.still(a.box) : undefined
    const where = a ? `At ${timecode(a.t0)}${a.t1 != null ? `–${timecode(a.t1)}` : ''}${a.box ? ', in the box I drew on the picture' : ''}` : ''
    const said = `${about ? `About my voiceover ${about}: ` : where ? `${where}: ` : ''}${text}`
    const context = `(AgentShot editor · project "${folder}" · ${onScreen === proposal ? 'the proposed cut' : 'the current version'} "${onScreen.title}"` +
      `${a ? ` · film time ${a.t0}${a.t1 != null ? `–${a.t1}` : ''} s${a.box ? ` · box x ${a.box.x.toFixed(3)} y ${a.box.y.toFixed(3)} w ${a.box.w.toFixed(3)} h ${a.box.h.toFixed(3)} of the picture` : ''}` : ''}` +
      `${attached.length ? ` · attached files: ${attached.join(', ')}` : ''})`
    try { await chat.say(`${said}\n\n${context}`, still) } catch (e) { fail(e); return }
    setAnchor(undefined); setDrawing(false); setInline(false); setAbout(undefined)
    if (attached.length) clearAttached(p.dir)
    film.setNotice('Sent to the chat.')
  }

  /** Files the user chose, into this project one after another; then Files shows them, to put in the film. */
  const addFiles = async (files: File[]) => {
    if (!chat.upload || sending) return
    for (const file of files) {
      setSending({ name: file.name, done: 0 })
      try { await chat.upload(file, done => setSending({ name: file.name, done })) }
      catch (e) { fail(e); setSending(null); return }
    }
    setSending(null)
    film.setNotice(files.length === 1 ? `${files[0].name} is in the project. Put it in the film from Files.` : `${files.length} files are in the project. Put them in the film from Files.`)
    setFootage(true)
  }

  const setCurrent = async (id: string) => {
    if (edited && !confirm('The edit isn’t saved as a version. Switch anyway? (History keeps it.)')) return
    try { setP(await window.agentshot.project.setCurrent(p.dir, id)) } catch (e) { fail(e) }
  }

  // keyboard, as in the app: Space · N note · B box · G go to · ←/→ ±1 s (⇧ ±5 s) · ⌘Z / ⇧⌘Z · Esc
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (recordingVoiceover || (e.target as HTMLElement).closest('textarea, input, select')) return
      const v = stage.current?.video
      const mod = e.metaKey || e.ctrlKey
      if (e.key === ' ') { e.preventDefault(); film.playPause() }
      else if (mod && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); void film.undoEdit(e.shiftKey) }
      else if (mod && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); void film.undoEdit(true) }
      else if ((e.key === 'n' || e.key === 'N') && !mod) { e.preventDefault(); noteHere() }
      else if ((e.key === 'b' || e.key === 'B') && !mod) { e.preventDefault(); v?.pause(); setDrawing(d => !d) }
      else if (e.key === 'ArrowLeft' && v) film.seek(Math.max(0, v.currentTime - (e.shiftKey ? 5 : 1)))
      else if (e.key === 'ArrowRight' && v) film.seek(Math.min(duration, v.currentTime + (e.shiftKey ? 5 : 1)))
      else if ((e.key === 'g' || e.key === 'G') && !mod && !e.altKey) { e.preventDefault(); film.goTo.current?.focus() }
      else if (e.key === 'Escape') { setAnchor(undefined); setDrawing(false); film.setEditing(null); film.setMoveMode(false) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const inlineAsk = inline && anchor && !footage ? (
    <InlineAsk label={anchorLabel!} onSend={text => { void send(text) }} onCancel={() => { setInline(false); setAnchor(undefined); setDrawing(false); setAbout(undefined) }} />
  ) : null
  const versions = p.versions.filter(v => v.id !== p.proposal)
  const fs = chat.fullscreen
  // In the conversation, where the chat can show the editor beside it: a card (the picture, play, and the way to the
  // editor), as tall as the chat gives it. Beside the chat, or in a chat with no such place: the whole editor.
  const compact = !!fs && !fs.on
  // the card asks for CARD_HEIGHT (main.tsx) and fits in what the chat gives (Claude.ai: about 320): the picture
  // shrinks, the header and the way to the editor stay in view
  const height = compact ? Math.max(200, Math.min(CARD_HEIGHT, chat.room ?? CARD_HEIGHT, chat.frame ?? CARD_HEIGHT)) : undefined
  useEffect(() => {
    if (compact) document.body.dataset.want = String(CARD_HEIGHT); else delete document.body.dataset.want
    return () => { delete document.body.dataset.want }
  }, [compact])

  return (
    <div data-compact={compact || undefined} className={cn('flex flex-col bg-panel text-fg', fs?.on ? 'h-screen' : compact ? '' : 'h-[680px]',
      // the card: no timeline or tools, the picture fills it
      compact && '[&_[data-film-tools]]:hidden [&_[data-contextual-tools]]:hidden')} style={height ? { height } : undefined}>
      <ExportDialog dir={p.dir} open={exporting} onOpenChange={setExporting} remote={!!chat.download} onDownload={chat.download} />
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line px-3">
        <img src={logo} alt="AgentShot" title="AgentShot" className="size-6 shrink-0 rounded-md" />
        {chat.projects
          ? <Tip label={chat.newProject ? 'All projects — switch or create a new one' : 'All projects — switch project'} side="bottom">
              <button data-projects-button onClick={() => { stage.current?.video?.pause(); setProjectsOpen(x => !x); setFootage(false) }} aria-label="Your projects" aria-expanded={projectsOpen}
                className={cn('flex h-7 min-w-0 max-w-[260px] items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors',
                  projectsOpen ? 'border-amber/60 bg-amber-soft text-fg' : 'border-line bg-raised/70 text-fg hover:border-line-strong hover:bg-hover')}>
                <FolderOpen className="size-3.5 shrink-0 text-dim" />
                <span className="truncate">{p.title}</span>
                <ChevronsUpDown className="size-3 shrink-0 text-dim" />
              </button>
            </Tip>
          : <span className="min-w-0 max-w-[260px] truncate rounded-md bg-hover/80 px-1.5 py-0.5 text-xs text-dim" title={p.dir}>{p.title}</span>}
        {chat.newProject && !compact && (
          <Tip label="Start a new project" side="bottom">
            <Button size="sm" variant="ghost" onClick={() => { stage.current?.video?.pause(); setProjectsOpen(false); setFootage(false); chat.newProject!() }} aria-label="New project">
              <Plus />New
            </Button>
          </Tip>
        )}
        {!compact && <select
          data-tour="versions"
          className="h-[22px] min-w-0 max-w-[240px] cursor-default appearance-none truncate rounded-md bg-hover/80 px-1.5 text-xs text-dim outline-none hover:text-fg"
          value={p.current} onChange={e => { void setCurrent(e.target.value) }} title="Versions"
        >
          {versions.map((v, i) => <option key={v.id} value={v.id}>v{i + 1} · {v.title}</option>)}
        </select>}
        <span className="flex-1" />
        {!compact && <>
        <Tip label={<>Undo <Kbd>⌘Z</Kbd></>} side="bottom"><Button size="iconSm" variant="ghost" aria-label="Undo" onClick={() => film.undoEdit(false)}><Undo2 /></Button></Tip>
        <Tip label={<>Redo <Kbd>⇧⌘Z</Kbd></>} side="bottom"><Button size="iconSm" variant="ghost" aria-label="Redo" onClick={() => film.undoEdit(true)}><Redo2 /></Button></Tip>
        <HistoryButton project={p} open={historyOpen} onOpenChange={setHistoryOpen} onRestored={np => { setP(np); film.setEditing(null) }} />
        {chat.upload && <Tip label="Add a video, picture or sound from this device" side="bottom">
          <Button size="iconSm" variant="ghost" disabled={!!sending} onClick={() => picker.current?.click()} aria-label="Add files"><FilePlus2 /></Button>
        </Tip>}
        <input ref={picker} type="file" multiple accept="video/*,audio/*,image/*" hidden onChange={e => { void addFiles(Array.from(e.target.files || []).filter(f => f.size > 0)); e.target.value = '' }} />
        <Tip label="Files: everything you brought in" side="bottom">
          <Button size="iconSm" variant={footage ? 'secondary' : 'ghost'} onClick={() => setFootage(x => !x)} aria-label="Files"><Images /></Button>
        </Tip>
        </>}
        {fs && <Tip label={fs.on ? 'Back into the chat' : 'Fill the window'} side="bottom">
          <Button size="iconSm" variant="ghost" onClick={fs.toggle} aria-label={fs.on ? 'Back into the chat' : 'Fill the window'}>{fs.on ? <Minimize2 /> : <Maximize2 />}</Button>
        </Tip>}
        {!compact && <Button data-tour="export" size="sm" variant="primary" onClick={() => setExporting(true)}><Upload />Export</Button>}
      </div>

      <div className={cn('relative flex min-h-0 flex-1 flex-col bg-canvas', compact ? 'gap-1.5 p-2' : 'gap-2 p-3')}>
        <FilmPanel
          film={film} p={p} setP={setP} fail={fail}
          anchor={anchor} setAnchor={setAnchor} drawing={drawing} setDrawing={setDrawing}
          inlineAsk={inlineAsk} noteHere={noteHere} onBox={() => setInline(true)}
          onClipPick={a => { setAnchor(a); setInline(true) }}
          onRangeEnd={r => { setAnchor({ t0: r.t0, t1: r.t1 }); setInline(true) }}
          onAttachVoiceover={src => { stage.current?.video?.pause(); setAbout(`@${voiceoverName(p.voiceovers || [], src)}`); setAnchor({ t0: time }); setInline(true) }}
          onVoiceoverSaved={() => {
            film.setNotice('Voiceover added to your video. You can trim, move or adjust it, or ask for changes in the chat.')
            tell({ last: 'recorded a voiceover; it is in the film now.' })
          }}
          cameraHere
          overlays={<>
            {footage && <FootagePanel project={p} onClose={() => setFootage(false)} onInsert={rel => { setFootage(false); film.insertFootage(rel, time) }} onAddFiles={chat.upload ? () => picker.current?.click() : null} />}
            {projectsOpen && chat.projects && chat.openProject && <ProjectsPanel load={chat.projects} current={folder} onOpen={chat.openProject} onNew={chat.newProject} onClose={() => setProjectsOpen(false)} />}
          </>}
          extra={sending && (
            <div role="status" className="space-y-1 rounded-lg bg-hover/60 px-3 py-2 text-xs">
              <p className="flex items-center gap-2"><Loader2 className="size-3.5 animate-spin text-amber" />Sending {sending.name}… {Math.round(sending.done * 100)}%</p>
              <div className="h-1 overflow-hidden rounded-full bg-hover"><div className="h-full bg-amber" style={{ width: `${sending.done * 100}%` }} /></div>
            </div>
          )}
          problem={problem} onDismissProblem={() => setProblem('')}
        />
        {compact && (
          <div data-card-bar className="flex shrink-0 items-center gap-2">
            <Button size="iconSm" variant="ghost" onClick={film.playPause} aria-label={film.playing ? 'Pause' : 'Play'}>{film.playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}</Button>
            <span className="text-xs tabular-nums text-dim">{timecode(time)} / {timecode(duration)}</span>
            <span className="flex-1" />
            <Button size="sm" variant="primary" onClick={fs!.toggle}><Maximize2 />Edit beside the chat</Button>
          </div>
        )}
      </div>
    </div>
  )
}
