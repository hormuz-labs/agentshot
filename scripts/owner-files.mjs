// Only the repository's owner changes the licence, the contributor agreement and the files that enforce them: a pull request
// from anyone else that touches one fails here. .github/CODEOWNERS is the list. Run on every pull request by
// .github/workflows/contributor-agreement.yml, from main, so a pull request can't edit the list that judges it.

import { readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** The paths in a CODEOWNERS file, without their leading slash. Only whole files and folders (ending in /) are understood. */
export function ownerPaths(text) {
  return text.split(/\r?\n/).map(l => l.replace(/#.*/, '').trim()).filter(Boolean).map(line => {
    const path = line.split(/\s+/)[0]
    if (!path.startsWith('/') || /[*?[\]!]/.test(path)) throw new Error(`CODEOWNERS: "${path}" is not a plain /file or /folder/`)
    return path.slice(1)
  })
}

/**
 * @param {{ files: { filename: string, previous_filename?: string }[], paths: string[], association?: string }} pr the files it
 *   changes, as GitHub lists them, the owner's paths, and how its author stands to the repository
 * @returns {{ ok: boolean, why: string }}
 */
export function ownerOnly({ files, paths, association }) {
  if (association === 'OWNER') return { ok: true, why: 'Opened by the repository’s owner.' }
  // case is ignored: on macOS and Windows "license" would land on top of "LICENSE". A renamed file counts under its old name too
  const held = paths.map(p => p.toLowerCase())
  const touched = files.flatMap(f => [f.filename, f.previous_filename]).filter(Boolean)
    .filter(f => held.some(p => p.endsWith('/') ? f.toLowerCase().startsWith(p) : f.toLowerCase() === p))
  return touched.length
    ? { ok: false, why: `Only the repository's owner can change these files. Take them out of this pull request, or open an issue about them:\n${[...new Set(touched)].map(f => `  ${f}`).join('\n')}` }
    : { ok: true, why: 'None of the owner’s files are changed.' }
}

/** Every file a pull request changes. GitHub lists 3,000 at most, so a bigger one can't be judged and is refused. */
export async function changedFiles({ repo, number, token, get = fetch }) {
  const files = []
  for (let page = 1; page <= 30; page++) {
    const res = await get(`https://api.github.com/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } })
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for the list of changed files`)
    const batch = await res.json()
    files.push(...batch)
    if (batch.length < 100) return files
  }
  throw new Error('This pull request changes 3,000 files or more, too many to check. Split it up.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { REPO: repo, PR_NUMBER: number, GITHUB_TOKEN: token, AUTHOR_ASSOCIATION: association } = process.env
  try {
    const paths = ownerPaths(readFileSync(new URL('../.github/CODEOWNERS', import.meta.url), 'utf8'))
    const files = association === 'OWNER' ? [] : await changedFiles({ repo, number, token })
    const r = ownerOnly({ files, paths, association })
    console.log(r.why)
    process.exitCode = r.ok ? 0 : 1
  } catch (e) {
    console.log(e.message)   // not knowing is a no
    process.exitCode = 1
  }
}
