// The README and user guide screenshots: a demo project in a throwaway profile (a real clip, a real edit of it
// as the proposed version, and a conversation with the agent's steps), captured at 2×:
//   docs/start.png   the home screen
//   docs/chat.png    the conversation, the film beside it, the project tree
//   docs/inline.png  a box drawn on the picture, and the message box that opens at it
//   docs/dark.png    the same as chat.png, in the dark theme (the README shows whichever matches the reader's)
//   npm run build && node scripts/screenshot.mjs
// The conversation and the proposal are staged (sent to the window as the agent would send them); nothing calls a model.
// The clip is Timofey the Pallas's cat, Moscow Zoo (CC BY 4.0, credited in the README), and both films are the site's.
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { dismissOnboarding } from '../test/e2e/onboarding.mjs'

const root = join(import.meta.dirname, '..')
const tmp = mkdtempSync('/tmp/mshot-')
const clip = 'Timofey.mp4', edit = 'v2 Cinematic, with his name.mp4'
copyFileSync(join(root, 'site', 'public', 'demo', 'before.mp4'), join(tmp, clip))
copyFileSync(join(root, 'site', 'public', 'demo', 'cinema-2.mp4'), join(tmp, edit))
const ask = 'Make it cinematic, and put his name on screen'

// the conversation as the agent leaves it: the request, its steps, its reply
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const said = (id, content) => ({ id: `r-${id}`, role: 'tool', toolCallId: id, content })
const conversation = film => [
  { id: 'u1', role: 'user', content: ask },
  { id: 'a1', role: 'assistant', content: '', toolCalls: [call('c1', 'analyze_video', { media: film })] },
  said('c1', '1 shot, steady; the cat is left of centre'),
  { id: 'a2', role: 'assistant', content: '', toolCalls: [call('c2', 'ffmpeg', { args: ['-i', film, '-filter_complex', '[0:v]crop…', 'renders/v2.mp4'] }), call('c3', 'propose_version', { title: 'Cinematic, with his name' })] },
  said('c2', 'ok'), said('c3', 'proposed v2'),
  { id: 'a3', role: 'assistant', content: 'Warmer light, deeper shadows and a wide 2.39:1 frame. “Timofey” sits bottom left, clear of his face.\n\nCompare before and after on the film, then keep it or send it back.' },
]

const app = await electron.launch({ cwd: root, args: ['.', `--user-data-dir=${join(tmp, 'ud')}`], env: { ...process.env, MANUL_PROJECTS: join(tmp, 'p') } })
const shot = async (win, name) => {
  // an error box would be photographed like anything else (e.g. resources/bsk-ext not fetched yet)
  const problem = win.getByText('Something didn’t work')
  if (await problem.isVisible()) throw new Error(`The app shows an error, so docs/${name}.png was not taken: ${await win.locator('[role="alertdialog"], [role="dialog"]').first().innerText()}`)
  await win.mouse.move(5, 400)
  await win.waitForTimeout(600)
  await win.screenshot({ path: join(tmp, `${name}.png`) })
  execFileSync('sips', ['-Z', '2400', join(tmp, `${name}.png`), '--out', join(root, 'docs', `${name}.png`)], { stdio: 'ignore' })
  console.log(`docs/${name}.png`)
}
try {
  const win = await app.firstWindow()
  win.setDefaultTimeout(20_000)
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(x => x.isVisible()) || BrowserWindow.getAllWindows()[0]; w.setSize(1440, 860); w.center() })
  await win.waitForSelector('text=What are we making?')
  await dismissOnboarding(win) // the first-run introduction would sit over the start screen
  // the app opens dark; the first three shots are the light theme
  const light = () => win.evaluate(() => document.documentElement.classList.remove('dark'))
  // a placeholder key so the agent's input shows (nothing is sent)
  await win.evaluate(() => window.agentshot.keys.set('GEMINI_API_KEY', 'screenshot-placeholder'))
  await win.reload()
  await win.waitForSelector('text=What are we making?')
  await light()
  await win.locator('textarea').fill(ask)
  await shot(win, 'start')

  await app.evaluate(({ ipcMain }, f) => { ipcMain.removeHandler('project:pick'); ipcMain.handle('project:pick', () => [f]) }, join(tmp, clip))
  await win.locator('textarea').fill('')
  await win.getByRole('button', { name: 'Choose files', exact: true }).click()
  await win.locator('button[aria-label="Start"]').click()
  await win.waitForSelector('[data-project-title]', { timeout: 30_000 })
  // the speakers job and the filmstrip finish first (each sends the project again, which would replace what's staged)
  await win.waitForSelector('text=Finding who speaks', { state: 'detached', timeout: 180_000 }).catch(() => {})
  await win.waitForFunction(() => { const i = [...document.querySelectorAll('[data-testid="timeline-filmstrip"] img')]; return i.length > 2 && i.every(x => x.complete) }, null, { timeout: 60_000 }).catch(() => {})
  await win.waitForTimeout(1500)

  // stage what the agent would have done: a proposed version, the conversation
  const dir = await win.locator('[data-project-row][aria-current="true"]').getAttribute('data-project-row')
  const [rel] = await win.evaluate(([d, f]) => window.agentshot.project.import(d, f), [dir, join(tmp, edit)])
  await win.waitForTimeout(1500)
  await win.waitForSelector('text=Finding who speaks', { state: 'detached', timeout: 180_000 }).catch(() => {}) // the import's own job
  await win.waitForSelector('text=/^Transcribing/', { state: 'detached', timeout: 180_000 }).catch(() => {}) // and its transcript
  const p = await win.evaluate(d => window.agentshot.project.open(d), dir)
  const film = p.versions[0].path
  const staged = {
    ...p,
    versions: [...p.versions, { id: 'v2', path: rel, title: 'Cinematic, with his name', createdAt: Date.now(), by: 'agent' }],
    proposal: 'v2',
    conversations: (p.conversations || []).map(c => (c.id === p.conversation ? { ...c, title: 'Timofey, but make it cinema' } : c)),
  }
  // sent again before each shot, in case a background job has sent the project since
  const stage = () => app.evaluate(({ BrowserWindow }, [d, np, msgs]) => {
    const wc = BrowserWindow.getAllWindows().find(x => x.isVisible()).webContents
    wc.send('project', np)
    wc.send('agui', d, { type: 'MESSAGES_SNAPSHOT', messages: msgs })
  }, [dir, staged, conversation(film)])
  const at = async t => { await win.evaluate(t => { const v = [...document.querySelectorAll('video')].find(v => v.checkVisibility()); v.pause(); v.currentTime = t }, t); await win.waitForTimeout(500) }
  await stage()
  await win.waitForTimeout(800)
  await at(3)
  await shot(win, 'chat')

  // a box around his face, and the message box that opens under it
  await stage()
  await win.waitForTimeout(500)
  await at(3)
  await win.locator('button:has-text("Box")').click()
  const v = await win.locator('video').first().boundingBox()
  // the picture is letterboxed: its 16:9 rectangle inside the player
  const ph = v.width * 9 / 16, top = v.y + (v.height - ph) / 2
  await win.mouse.move(v.x + v.width * 0.19, top + ph * 0.28); await win.mouse.down()
  await win.mouse.move(v.x + v.width * 0.42, top + ph * 0.56, { steps: 8 }); await win.mouse.up()
  await win.locator('[data-inline-ask] textarea').fill('punch in on his face')
  await shot(win, 'inline')
  await win.keyboard.press('Escape')

  await win.evaluate(() => document.documentElement.classList.add('dark'))
  await stage()
  await win.waitForTimeout(800)
  await at(3)
  await shot(win, 'dark')
} finally { await app.close() }
