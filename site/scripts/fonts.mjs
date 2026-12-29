// Writes the site's text fonts into one stylesheet, public/fonts/text-<hash>.css, with the letters inside it. The page's styles are inlined, so a
// font fetched on its own always arrives after the first paint and every word changes shape in front of the visitor. A stylesheet holds the first
// paint until it is there, so the page is drawn once, in its own type. It is about 50 KB, cached for a year, and shared by every page.
// Accented letters outside Latin-1 stay in a file of their own, fetched only by a page that has one.
// usage: node scripts/fonts.mjs   (after updating the @fontsource packages; test/build.mjs says when it is out of date)
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const site = join(import.meta.dirname, '..'), out = join(site, 'public', 'fonts')
const ARCHIVO = join(site, 'node_modules/@fontsource-variable/archivo'), PLEX = join(site, 'node_modules/@fontsource/ibm-plex-mono')
const EXT = 'archivo-latin-ext-wght-normal.woff2'

/** One @font-face of a fontsource stylesheet, by the name in the comment above it. */
export const face = (css, name) => {
  const m = css.match(new RegExp(`/\\* ${name} \\*/\\s*(@font-face \\{[^}]+\\})`))
  if (!m) throw new Error(`no ${name} in the stylesheet`)
  return m[1]
}
/** The same rule with the font at `file` inside it (or at `url`). */
export const embed = (rule, src) => rule.replace(/src:[^;]+;/, `src: url(${src}) format('woff2');`).replace(/\s*\n\s*/g, ' ')
const data = file => `data:font/woff2;base64,${readFileSync(file).toString('base64')}`

export function build() {
  const wght = readFileSync(join(ARCHIVO, 'wght.css'), 'utf8'), mono = readFileSync(join(PLEX, '500.css'), 'utf8')
  const css = [
    embed(face(wght, 'archivo-latin-wght-normal'), data(join(ARCHIVO, 'files/archivo-latin-wght-normal.woff2'))),
    embed(face(mono, 'ibm-plex-mono-latin-500-normal'), data(join(PLEX, 'files/ibm-plex-mono-latin-500-normal.woff2'))),
    embed(face(wght, 'archivo-latin-ext-wght-normal'), `/fonts/${EXT}`),
  ].join('\n') + '\n'
  return { css, name: `text-${createHash('sha256').update(css).digest('hex').slice(0, 10)}.css` }
}

if (process.argv[1] === import.meta.filename) {
  const { css, name } = build()
  mkdirSync(out, { recursive: true })
  for (const f of readdirSync(out)) if (/^text-[a-f0-9]{10}\.css$/.test(f) && f !== name) rmSync(join(out, f))
  writeFileSync(join(out, name), css)
  copyFileSync(join(ARCHIVO, 'files', EXT), join(out, EXT))
  writeFileSync(join(site, 'src/data/fonts.json'), JSON.stringify({ css: `/fonts/${name}` }) + '\n')
  console.log(`/fonts/${name}: ${Math.round(css.length / 1024)} KB`)
}
