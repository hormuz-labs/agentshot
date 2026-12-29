// Says whether a pull request carries its author's agreement to the Contributor License Agreement (CLA.md): the
// sentence below, ticked, in the pull request's description. The description and its history stay on GitHub, which is
// the record that they agreed. Run by .github/workflows/contributor-agreement.yml on every pull request.

import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** What a contributor ticks. The pull request template carries it, with the agreement's name as a link to it on main. */
export const AGREEMENT = 'I have read the Contributor License Agreement in CLA.md. I agree to it and transfer ownership of this contribution to the owner of AgentShot.'

/** Where the agreement is, in full: a pull request's page has no folder for a short link to start from. */
export const LINK = 'https://github.com/hormuz-labs/agentshot/blob/main/CLA.md'

const plain = text => text
  .replace(/<!--[\s\S]*?-->/g, '')                 // a commented-out line was not said
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')         // a link reads as its words
  .replace(/`|\*\*|__/g, '')                        // bold or code around the words changes nothing; a lone * is a bullet

/**
 * @param {{ body?: string | null, association?: string, type?: string }} pr the description, how the author stands to
 *   the repository (GitHub's author_association) and what kind of account they are
 * @returns {{ ok: boolean, why: string }}
 */
export function agreed({ body, association, type }) {
  // the copyright holder's own account has nobody to make the agreement with
  if (association === 'OWNER') return { ok: true, why: 'The repository’s owner needs no agreement with themselves.' }
  // a bot can't agree to anything; what it sends is a version number changed by a rule
  if (type === 'Bot') return { ok: true, why: 'Opened by a bot.' }
  const want = AGREEMENT.toLowerCase()
  let unticked = false
  for (const line of plain(body || '').split(/\r?\n/)) {
    const box = /^\s*[-*+]\s*\[([ xX])\]\s*(.*)$/.exec(line)
    if (!box || box[2].replace(/\s+/g, ' ').trim().toLowerCase() !== want) continue
    if (box[1] !== ' ') return { ok: true, why: 'The Contributor License Agreement is ticked.' }
    unticked = true
  }
  return {
    ok: false,
    why: unticked
      ? `The Contributor License Agreement is in the description but not ticked. Read it at ${LINK}, then tick the box: change "- [ ]" to "- [x]".`
      : `This pull request doesn't say its author agrees to the Contributor License Agreement. Read it at ${LINK}, then add this line to the description:\n\n- [x] ${AGREEMENT}`,
  }
}

// run as a program, not imported: said in a way that holds on Windows (drive letters) and through linked folders
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const r = agreed({ body: process.env.PR_BODY, association: process.env.AUTHOR_ASSOCIATION, type: process.env.AUTHOR_TYPE })
  console.log(r.why)
  process.exit(r.ok ? 0 : 1)
}
