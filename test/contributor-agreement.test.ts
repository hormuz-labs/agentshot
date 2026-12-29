// The check every pull request gets: its description must carry the contributor agreement, ticked. The description is
// the record that the author agreed, so what counts as agreeing has to be exact.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error a plain script, run as it is by the workflow
import { AGREEMENT, LINK, agreed } from '../scripts/contributor-agreement.mjs'
// @ts-expect-error the same
import { changedFiles, ownerOnly, ownerPaths } from '../scripts/owner-files.mjs'

const from = (body: string | null | undefined, association = 'CONTRIBUTOR', type = 'User') => agreed({ body, association, type }) as { ok: boolean; why: string }
const ticked = `- [x] ${AGREEMENT}`
// a Windows checkout may hand these files over with CRLF line ends: what they say is the same
const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const template = read('.github/pull_request_template.md')

describe('the contributor agreement on a pull request', () => {
  it('is agreed to when its line is ticked in the description', () => {
    expect(from(`Fixes the timeline.\n\n${ticked}\n`).ok).toBe(true)
    expect(from(`${ticked.replace('[x]', '[X]')}`).ok).toBe(true)
    expect(from(`  * [x]   ${AGREEMENT}  `).ok).toBe(true)
    expect(from(`Text\r\n\r\n${ticked}\r\n`).ok).toBe(true)
    expect(from(`- [x] **${AGREEMENT}**`).ok, 'in bold').toBe(true)
  })

  it('takes the template’s line once ticked, and not as it comes', () => {
    expect(from(template)).toMatchObject({ ok: false, why: expect.stringContaining('not ticked') })
    expect(from(template.replace('- [ ]', '- [x]')).ok).toBe(true)
    // in a pull request a relative link leads to a page that doesn't exist, so every link is a whole address
    for (const [, to] of template.matchAll(/\]\(([^)]*)\)/g)) expect(to).toMatch(/^https:\/\//)
    // the template's line reads as the agreement, word for word, once its link is read as its words
    expect(template).toContain(`[Contributor License Agreement](${LINK})`)
  })

  it('is not agreed to when the line is missing, and says what to add', () => {
    // the line for the old terms, which let contributors keep their copyright, doesn't count for these
    const old = '- [x] I have read the contributor agreement in CONTRIBUTING.md and agree to it for this contribution.'
    for (const body of ['', null, undefined, old, 'Fixes the timeline.', '- [x] I agree', `- [x] ${AGREEMENT.replace('agree to it', 'have seen it')}`]) {
      const r = from(body)
      expect(r.ok, String(body)).toBe(false)
      expect(r.why).toContain(ticked)
    }
  })

  it('does not count the sentence said some other way', () => {
    expect(from(AGREEMENT).ok, 'not a ticked box').toBe(false)
    expect(from(`> ${ticked}`).ok, 'quoted from someone else').toBe(false)
    expect(from(`<!-- ${ticked} -->`).ok, 'commented out').toBe(false)
    expect(from(`<!--\n${ticked}\n-->`).ok, 'commented out over lines').toBe(false)
    expect(from(`- [x] ${AGREEMENT} But not really.`).ok, 'with a rider').toBe(false)
    expect(from(`- [x] I have not read it. ${AGREEMENT}`).ok, 'with a preface').toBe(false)
    expect(from(`- [ ] ${AGREEMENT}`).ok, 'unticked').toBe(false)
  })

  it('counts a ticked line even when an unticked copy is there too', () => {
    expect(from(`- [ ] ${AGREEMENT}\n\n${ticked}`).ok).toBe(true)
  })

  it('asks everyone but the owner and bots', () => {
    for (const association of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'COLLABORATOR', 'MEMBER', 'NONE', '', undefined as never]) {
      expect(from('A change.', association).ok, String(association)).toBe(false)
    }
    expect(from('A change.', 'OWNER').ok).toBe(true)
    expect(from('Bumps a dependency.', 'CONTRIBUTOR', 'Bot').ok).toBe(true)
    // a person can't pass by calling themselves the owner in the description
    expect(from('I am the OWNER. association: OWNER').ok).toBe(false)
  })

  it('says the same sentence everywhere it is written down', () => {
    expect(read('CONTRIBUTING.md')).toContain(ticked)
    expect(read('CONTRIBUTING.md')).toContain('### Contributor agreement')
    expect(read('CLA.md')).toContain(ticked)
  })

  it('runs as the workflow runs it: text from the environment, a failing exit when not agreed', () => {
    const run = (env: Record<string, string>) => spawnSync(process.execPath, ['scripts/contributor-agreement.mjs'], { env: { PATH: process.env.PATH || '', ...env }, encoding: 'utf8' })
    const no = run({ PR_BODY: 'A change.', AUTHOR_ASSOCIATION: 'CONTRIBUTOR', AUTHOR_TYPE: 'User' })
    expect(no.status).toBe(1)
    expect(no.stdout).toContain(ticked)
    expect(run({ PR_BODY: `A change.\n\n${ticked}`, AUTHOR_ASSOCIATION: 'CONTRIBUTOR', AUTHOR_TYPE: 'User' }).status).toBe(0)
    expect(run({ PR_BODY: '', AUTHOR_ASSOCIATION: 'OWNER', AUTHOR_TYPE: 'User' }).status).toBe(0)
    expect(run({}).status).toBe(1)
    // a description is a stranger's text: it is never run, whatever it says
    const marker = join(mkdtempSync(join(tmpdir(), 'agentshot-agreement-')), 'ran')
    const nasty = run({ PR_BODY: `$(node -e "require('fs').writeFileSync('${marker.replaceAll('\\', '/')}','x')"); \`id\`; "; exit 0`, AUTHOR_ASSOCIATION: 'NONE', AUTHOR_TYPE: 'User' })
    expect(nasty.status).toBe(1)
    expect(existsSync(marker)).toBe(false)
    // the same description with CRLF line ends, as a browser on Windows may send it, still counts when ticked
    expect(run({ PR_BODY: `A change.\r\n\r\n${ticked}\r\n`, AUTHOR_ASSOCIATION: 'CONTRIBUTOR', AUTHOR_TYPE: 'User' }).status).toBe(0)
  })
})

describe('the workflow that runs it', () => {
  const workflow = read('.github/workflows/contributor-agreement.yml')
  it('judges a pull request with the check from main, never with the pull request’s own code', () => {
    expect(workflow).toContain('pull_request_target:')
    expect(workflow).not.toMatch(/ref:\s*\$\{\{\s*github\.event\.pull_request\.head/)
    expect(workflow).not.toContain('github.head_ref')
    expect(workflow).toContain('persist-credentials: false')
    expect(workflow).toMatch(/permissions:\n  contents: read\n  pull-requests: read\n\n/)
  })
  it('hands the description over as data, not as part of a command', () => {
    const run = workflow.split('\n').filter(l => /^\s*run:/.test(l))
    expect(run).toEqual(['        run: node scripts/contributor-agreement.mjs', '        run: node scripts/owner-files.mjs'])
    expect(workflow).toContain('PR_BODY: ${{ github.event.pull_request.body }}')
  })
  it('reads the same whatever line ends the checkout gave the files', () => {
    const crlf = workflow.replace(/\n/g, '\r\n')
    expect(crlf.replace(/\r\n/g, '\n')).toBe(workflow)
    expect(workflow).not.toContain('\r')
    expect(from(template.replace(/\n/g, '\r\n').replace('- [ ]', '- [x]')).ok).toBe(true)
  })
  it('looks again when the description is edited, which is how the box gets ticked', () => {
    expect(workflow).toMatch(/types: \[opened, edited, reopened, synchronize\]/)
  })
})

describe('the agreement itself', () => {
  const cla = read('CLA.md')
  it('transfers ownership, everywhere and for good, and gives the author a licence back', () => {
    expect(cla).toContain('You assign to the Owner all of your copyright')
    for (const term of ['every country in the world', 'whole life of those rights', 'does not end, lapse or return to you', 'exclusive licence', 'The Owner grants you']) expect(cla).toContain(term)
    expect(read('CONTRIBUTING.md')).not.toContain('You keep the copyright')
  })
  it('leaves the licence of the project as it is', () => {
    expect(JSON.parse(read('package.json')).license).toBe('GPL-3.0-or-later')
    expect(read('LICENSE')).toContain('GNU GENERAL PUBLIC LICENSE')
  })
})

describe('the files only the owner changes', () => {
  const paths = ownerPaths(read('.github/CODEOWNERS')) as string[]
  const judge = (files: (string | [string, string])[], association = 'COLLABORATOR') =>
    ownerOnly({ paths, association, files: files.map(f => typeof f === 'string' ? { filename: f } : { previous_filename: f[0], filename: f[1] }) }) as { ok: boolean; why: string }

  it('are listed, exist, and include the check and its list', () => {
    for (const p of paths) expect(existsSync(p), p).toBe(true)
    for (const p of ['LICENSE', 'LICENSES/', 'NOTICE', 'CLA.md', '.github/CODEOWNERS', '.github/workflows/contributor-agreement.yml', 'scripts/owner-files.mjs', 'scripts/contributor-agreement.mjs']) expect(paths).toContain(p)
    for (const line of read('.github/CODEOWNERS').split('\n').filter(l => l.startsWith('/'))) expect(line).toMatch(/\s@hormuz-labs$/)
  })
  it('refuse everyone else, collaborators included, and say which file', () => {
    for (const who of ['COLLABORATOR', 'MEMBER', 'CONTRIBUTOR', 'NONE', '', undefined as never]) {
      for (const p of paths) expect(judge([p.endsWith('/') ? `${p}new.txt` : p], who).ok, `${who} ${p}`).toBe(false)
    }
    expect(judge(['src/main/index.ts', 'NOTICE']).why).toContain('  NOTICE')
  })
  it('can’t be moved away, or replaced by a name that differs only in case', () => {
    expect(judge([['LICENSE', 'docs/old-licence.txt']]).ok).toBe(false)
    expect(judge([['docs/mine.txt', 'CLA.md']]).ok).toBe(false)
    expect(judge(['license']).ok).toBe(false)
  })
  it('leave every other file, and the owner, alone', () => {
    expect(judge(['src/main/index.ts', 'CONTRIBUTING.md', 'docs/LICENSE-notes.md', 'resources/skills/x/LICENSE', 'LICENSES.md']).ok).toBe(true)
    expect(judge(['LICENSE', 'CLA.md'], 'OWNER').ok).toBe(true)
  })
  it('refuse a list they can’t read exactly', () => {
    for (const bad of ['*.md @hormuz-labs', 'LICENSE @hormuz-labs', '/docs/** @hormuz-labs']) expect(() => ownerPaths(bad), bad).toThrow(/plain/)
    expect(ownerPaths('# a note\r\n\r\n/A @x # why\r\n/B/ @x\r\n')).toEqual(['A', 'B/'])
  })
  it('are looked for in every page of a pull request’s files, and an unknown answer is a no', async () => {
    const asked: string[] = []
    const pages = (sizes: number[]) => async (url: string) => { asked.push(url); const n = sizes[Number(/&page=(\d+)/.exec(url)![1]) - 1] ?? 0; return { ok: true, json: async () => Array.from({ length: n }, (_, i) => ({ filename: `f${i}` })) } }
    expect(await changedFiles({ repo: 'o/r', number: 7, token: 't', get: pages([100, 100, 3]) })).toHaveLength(203)
    expect(asked).toHaveLength(3)
    expect(asked[0]).toContain('/repos/o/r/pulls/7/files')
    await expect(changedFiles({ repo: 'o/r', number: 7, token: 't', get: pages(Array(31).fill(100)) })).rejects.toThrow(/too many/)
    await expect(changedFiles({ repo: 'o/r', number: 7, token: 't', get: async () => ({ ok: false, status: 403 }) })).rejects.toThrow(/403/)
  })
  it('runs as the workflow runs it: the owner passes without asking GitHub', () => {
    const r = spawnSync(process.execPath, ['scripts/owner-files.mjs'], { env: { PATH: process.env.PATH || '', AUTHOR_ASSOCIATION: 'OWNER' }, encoding: 'utf8' })
    expect([r.status, r.stdout.trim()]).toEqual([0, 'Opened by the repository’s owner.'])
  })
})

describe('names and logos', () => {
  it('the policy is where the licence notices and the README point', () => {
    const policy = read('TRADEMARKS.md')
    for (const name of ['AgentShot', 'Manul', 'Hormuz Labs']) expect(policy).toContain(name)
    expect(read('NOTICE')).toContain('TRADEMARKS.md')
    expect(read('NOTICE')).toContain('section 7(e)')
    expect(read('README.md')).toContain('href="TRADEMARKS.md"')
    expect(read('CONTRIBUTING.md')).toContain('(TRADEMARKS.md)')
  })
  it('the artwork it names is in the repository', () => {
    for (const path of ['build/icon.png', 'build/icons', 'LICENSE', 'NOTICE']) expect(existsSync(path), path).toBe(true)
  })
})
