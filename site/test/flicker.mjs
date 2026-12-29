// Nothing the visitor has already seen is ever taken away, moved or redrawn while a page loads: node test/flicker.mjs [url]
//   a cold load on a slow connection and a slow computer, looking at the top of the page on every frame from the first paint.
//   It caught the old hero: painted, hidden while its entrance got ready, then brought back about a second later.
import { chromium } from 'playwright-core'
const base = process.argv[2] || 'http://localhost:4321/'
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({ executablePath: CHROME })
const errors = []
const check = (ok, what) => { if (!ok) errors.push(what) }

const watch = () => {
  window.__log = []; window.__shift = 0
  new PerformanceObserver(l => l.getEntries().forEach(e => { window.__shift += e.value })).observe({ type: 'layout-shift', buffered: true })
  // how much of an element shows: its own and its parents' opacity, and for text split into letters the least visible letter
  const shows = el => {
    let o = 1
    for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); o *= s.visibility === 'hidden' ? 0 : Number(s.opacity) }
    for (const e of el.querySelectorAll('*')) { const s = getComputedStyle(e), t = s.transform === 'none' ? null : new DOMMatrix(s.transform); if (Number(s.opacity) < o) o = Number(s.opacity); if (t && Math.abs(t.f) > 3) o = 0 }
    return o
  }
  const frame = () => {
    if (performance.getEntriesByName('first-contentful-paint').length) {
      const now = {}
      document.querySelectorAll('main h1, main .lede, main [data-hero-cta], header .brand, .screen .film-card, .screen .nt').forEach((el, i) => { const r = el.getBoundingClientRect(); if (r.top < innerHeight) now[`${el.tagName.toLowerCase()}.${el.className || ''}#${i}`] = [shows(el), Math.round(r.top), Math.round(r.width)] })
      window.__log.push({ t: Math.round(performance.now()), font: document.fonts.check('800 40px "Archivo Variable"'), now })
    }
    if (performance.now() < 4800) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

// one page at a time: several slowed-down pages at once starve each other, nothing paints until everything has arrived, and the flicker goes unseen
for (const [path, colorScheme] of [['', 'light'], ['', 'dark'], ['compare/', 'light'], ['remove-filler-words/', 'dark']]) {
  const where = `/${path} in ${colorScheme}`, page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 120, downloadThroughput: 4e5, uploadThroughput: 2e5 })
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 })
  await page.addInitScript(watch)
  await page.goto(new URL(path, base).href, { waitUntil: 'load' })
  await page.waitForFunction(() => performance.now() > 4900)
  const { log, shift } = await page.evaluate(() => ({ log: window.__log, shift: window.__shift }))
  check(log.length > 60, `${where}: only ${log.length} frames were seen`)
  check(log[0]?.font, `${where}: the first paint is not in the page's own type`)
  check(shift < .005, `${where}: the page shifts by ${shift.toFixed(4)} while it loads`)
  const best = {}, told = new Set()
  for (const { t, now } of log) for (const [el, [o, top, width]] of Object.entries(now)) {
    const b = best[el] ??= { o, top, width }
    const say = what => { if (!told.has(el)) { told.add(el); errors.push(`${where}: ${el} ${what} at ${t} ms`) } }
    if (o < b.o - .02) say('is hidden after it was shown')
    if (b.o > .9 && Math.abs(width - b.width) > 1) say('changes width after it was shown')
    if (o > b.o) b.o = o
  }
  await page.close()
}
await browser.close()
console.log(errors.length ? 'ERRORS\n' + errors.join('\n') : 'no errors')
process.exitCode = errors.length ? 1 : 0
