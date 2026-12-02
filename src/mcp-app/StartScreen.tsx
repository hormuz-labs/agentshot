// The editor with no projects yet (AgentShot in the cloud): bring videos in by dropping them here or choosing them; the
// first starts the project, the rest go into it, and the editor opens on it. A link given in the chat works too (add_video), so it says so.
import { useRef, useState } from 'react'
import { ArrowLeft, Loader2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { filesOf, type Sent } from './upload'
import logo from './logo.png'

export function StartScreen({ send, onDone, fill, onBack }: { send(file: File, progress: (done: number) => void, into?: string): Promise<Sent>; onDone(sent: Sent): void; /** beside the chat: fill it */ fill?: boolean; /** back to the project it was opened from */ onBack?(): void }) {
  const picker = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [sending, setSending] = useState<{ name: string; done: number; n: number; of: number } | null>(null)
  const [problem, setProblem] = useState('')
  // some arrived before one failed: they're a project already, to open when the user has read what went wrong
  const [partly, setPartly] = useState<Sent | undefined>()

  const take = async (files: File[]) => {
    if (!files.length || sending) return
    setProblem('')
    let made: Sent | undefined
    for (const [i, file] of files.entries()) {
      setSending({ name: file.name, done: 0, n: i + 1, of: files.length })
      try { made = await send(file, done => setSending({ name: file.name, done, n: i + 1, of: files.length }), made?.folder) }
      catch (e) {
        setProblem(`${file.name} didn’t arrive: ${(e as Error).message}${made ? ` The ${i === 1 ? 'one' : i} before it did.` : ''}`)
        setPartly(made)
        setSending(null)
        return
      }
    }
    if (made) onDone(made)
  }

  const pct = sending ? Math.round(sending.done * 100) : 0
  return (
    <div
      className={cn('relative flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-line bg-canvas p-8 text-center text-fg', fill ? 'h-[calc(100vh-1.5rem)]' : 'h-[420px]', over && 'border-amber bg-amber-soft')}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setOver(false) }}
      onDrop={e => { e.preventDefault(); setOver(false); void take(filesOf(e.dataTransfer.files)) }}
    >
      {onBack && !sending && <Button size="sm" variant="ghost" className="absolute left-3 top-3" onClick={onBack}><ArrowLeft />Back</Button>}
      {sending ? (
        // one file on its way: only that, in the middle
        <div role="status" aria-live="polite" className="flex w-full max-w-sm flex-col items-center gap-3">
          <Loader2 className="size-8 animate-spin text-amber" />
          <p className="text-lg font-semibold">{sending.of > 1 ? `Sending ${sending.n} of ${sending.of}` : 'Sending your video'}</p>
          <p className="w-full truncate text-sm text-dim" title={sending.name}>{sending.name}</p>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-hover"><div className="h-full rounded-full bg-amber transition-[width] duration-300" style={{ width: `${pct}%` }} /></div>
          {/* all of it sent: the worker makes a project of it */}
          <p className="text-xs tabular-nums text-dim">{pct < 100 ? `${pct}%` : 'Getting it ready…'}</p>
        </div>
      ) : (
        <div className="flex max-w-md flex-col items-center gap-4">
          <img src={logo} alt="" className="size-12 rounded-xl" />
          <div>
            <p className="text-lg font-semibold">Bring in your videos to edit</p>
            <p className="mt-1 text-sm text-dim">Drop them here, or choose them: videos, pictures, music. You can also paste a link in the chat.</p>
          </div>
          {partly
            ? <Button variant="primary" onClick={() => onDone(partly)}>Open what arrived</Button>
            : <Button variant="primary" onClick={() => picker.current?.click()}><Upload />Choose files</Button>}
          {problem && <p role="alert" className="text-sm text-red-400">{problem}</p>}
        </div>
      )}
      <input ref={picker} type="file" multiple accept="video/*,audio/*,image/*" hidden onChange={e => { void take(filesOf(e.target.files)); e.target.value = '' }} />
    </div>
  )
}
