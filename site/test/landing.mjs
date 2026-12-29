// The landing page's own moving parts, in real Chrome: node test/landing.mjs [url]
//   the film that opens the page and its notes (each goes to its moment, the one playing is lit, and it can be paused),
//   the jobs (one on screen at a time, chosen like tabs), an example's prompt, and no sideways scroll on a phone.
import { chromium } from 'playwright-core'
const url = process.argv[2] || 'http://localhost:4321/'
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({ executablePath: CHROME, args: ['--autoplay-policy=no-user-gesture-required'] })
const errors = []
const check = (ok, what) => { if (!ok) errors.push(what) }
const open = async (opts) => {
  const page = await browser.newPage(opts)
  page.on('pageerror', e => errors.push(`page error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.goto(url, { waitUntil: 'load' })   // the film starts by itself, so the network never goes idle
  await page.waitForTimeout(500)
  return page
}
const lit = page => page.evaluate(() => [...document.querySelectorAll('.nt')].map((n, i) => n.getAttribute('aria-current') === 'true' ? i : -1).filter(i => i >= 0))
const FROM = [0, 18, 26, 32, 38], NOTES = FROM.length   // where each note's scene starts in the film, on its beats

// 1. with reduced motion the film is a still picture until a note is picked, and then it shows that note's result without playing
{
  const page = await open({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }), film = page.locator('#film-loop')
  await page.waitForTimeout(1200)
  check(await film.evaluate(v => v.paused && !v.getAttribute('src')), 'with reduced motion the film on the page loads or plays by itself')
  check(await page.locator('#hold').getAttribute('aria-label') === 'Play the film', 'with reduced motion the film cannot be started by hand')
  await page.locator('.nt').nth(1).click()
  await page.waitForFunction(() => { const v = document.getElementById('film-loop'); return v.readyState >= 2 && Math.abs(v.currentTime - 24.2) < .2 }, null, { timeout: 8000 })
    .catch(() => errors.push('with reduced motion a note does not show its result'))
  check(await film.evaluate(v => v.paused), 'with reduced motion a note starts the film playing')
  check((await lit(page)).join() === '1', 'with reduced motion the note that was picked is not lit')
  await page.close()
}

// 2. with motion: the film is on the first screen and plays by itself, a note goes to its scene, and it can be paused
{
  const page = await open({ viewport: { width: 1440, height: 900 } }), film = page.locator('#film-loop')
  const at = () => film.evaluate(v => v.currentTime)
  const box = await page.locator('.film-card').boundingBox()
  check(box.y + box.height <= 900 && box.width >= 900, `the film is not whole and large on the first screen: ${JSON.stringify(box)}`)
  check(await page.locator('.nt').count() === NOTES, `the film has ${await page.locator('.nt').count()} notes, expected ${NOTES}`)
  await page.waitForFunction(() => { const v = document.getElementById('film-loop'); return !v.paused && v.currentTime > .3 }, null, { timeout: 10000 })
    .catch(() => errors.push('the film on the first screen does not play by itself'))
  for (const i of [3, 1]) {
    await page.locator('.nt').nth(i).click()
    await page.waitForTimeout(700)
    const t = await at()
    check(t >= FROM[i] - .05 && t < FROM[i] + 3, `note ${i + 1} goes to ${t} s, expected ${FROM[i]} s`)
    check((await lit(page)).join() === String(i), `note ${i + 1} is not the only one lit while its scene plays`)
  }
  await film.evaluate(v => { v.currentTime = 25.7 })
  await page.waitForFunction(() => document.querySelectorAll('.nt')[2].getAttribute('aria-current') === 'true', null, { timeout: 4000 })
    .catch(() => errors.push('the lit note does not follow the film into the next scene'))
  await page.locator('#hold').click()
  check(await film.evaluate(v => v.paused), 'the pause button does not pause the film')
  await page.evaluate(() => scrollTo(0, 3000)); await page.waitForTimeout(600); await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(800)
  check(await film.evaluate(v => v.paused), 'a film the visitor paused starts again when they scroll back to it')
  await page.locator('#hold').click()
  check(await film.evaluate(v => !v.paused), 'the play button does not start the film again')

  // 3. the jobs: one at a time, and the one chosen plays
  const shown = () => page.evaluate(() => [...document.querySelectorAll('#make .job')].filter(j => j.offsetParent).map(j => j.dataset.i))
  check((await shown()).join() === '0', `the jobs showing at first are [${await shown()}], expected only the first`)
  await page.locator('#make .tabs label').nth(3).click()
  check((await shown()).join() === '3', `after choosing the fourth job, [${await shown()}] are showing`)
  await page.locator('#make .job[data-i="3"] video').scrollIntoViewIfNeeded()
  await page.waitForFunction(() => !!document.querySelector('#make .job[data-i="3"] video').getAttribute('src'), null, { timeout: 8000 })
    .catch(() => errors.push('the chosen job\'s film never loaded'))
  await page.locator('#jt-3').press('ArrowLeft')
  check((await shown()).join() === '2', 'the arrow keys do not move between jobs')

  // 4. an example opens with the prompt that made it
  await page.locator('#examples [data-ex]').first().click()
  check(await page.locator('#ex').evaluate(d => d.open), 'an example does not open')
  check((await page.locator('#ex-prompt').textContent()).length > 100, 'an example opens without its prompt')
  await page.locator('#ex .close').click()
  check(!(await page.locator('#ex').evaluate(d => d.open)), 'an example does not close')

  // the six ways: in each row the pictures start on one line, however long each card's text runs
  for (const width of [1440, 2000, 900]) {
    await page.setViewportSize({ width, height: 900 })
    const rows = await page.evaluate(() => { const by = {}; for (const w of document.querySelectorAll('.way')) { const r = Math.round(w.getBoundingClientRect().top + scrollY); (by[r] ||= []).push(Math.round(w.querySelector('.art').getBoundingClientRect().top + scrollY)) } return Object.values(by) })
    check(rows.every(r => r.every(t => Math.abs(t - r[0]) <= 1)), `at ${width} px the pictures in a row of ways do not line up: ${JSON.stringify(rows)}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  // the examples open on a picture, not on the black most of them start with
  await page.locator('.reels').scrollIntoViewIfNeeded()
  await page.waitForFunction(() => [...document.querySelectorAll('.reels video')].every(v => v.readyState >= 2), null, { timeout: 10000 }).catch(() => errors.push('the examples do not load when they are scrolled to'))
  // looked at a moment after the start each one names, whatever it has played to by now
  await page.evaluate(() => Promise.all([...document.querySelectorAll('.reels video')].map(v => new Promise(done => { v.pause(); v.addEventListener('seeked', done, { once: true }); v.currentTime = Number(v.src.split('#t=')[1]) + 1 }))))
  const dark = await page.evaluate(() => [...document.querySelectorAll('.reels video')].filter(v => {
    const x = Object.assign(document.createElement('canvas'), { width: 64, height: 36 }).getContext('2d'); x.drawImage(v, 0, 0, 64, 36)
    const d = x.getImageData(0, 0, 64, 36).data; let bright = 0
    for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) > 90) bright++
    return bright < 6
  }).map(v => `${v.currentSrc} at ${v.currentTime}`))
  check(!dark.length, `examples that open on black: ${dark.join(', ')}`)
  // 5. the film opens from its button and from the picture
  for (const sel of ['.watch', '.film-card']) {
    await page.locator(sel).click()
    check(await page.locator('#film').evaluate(d => d.open), `${sel} does not open the film`)
    await page.locator('#film .close').click()
  }

  // 6. the film: the one file, the length the page says, playing silently on the page and with sound once opened
  const FILM = '/film/notes-to-cuts.mp4', LOOP = '/film/notes-to-cuts-loop.mp4', SMALL = '/film/notes-to-cuts-small.mp4'
  const file = await page.request.get(new URL(LOOP, url).href)
  check(file.ok(), `${LOOP} is not served`)
  check((await file.body()).length < 6 * 1024 * 1024, `${LOOP} is over 6 MB, too heavy to play by itself on the page`)
  const small = await page.request.get(new URL(SMALL, url).href)
  check(small.ok() && (await small.body()).length < 3 * 1024 * 1024, `${SMALL} is missing or over 3 MB, too heavy for a phone`)
  check((await page.request.get(new URL(FILM, url).href)).ok(), `${FILM} is not served`)
  const vtt = await (await page.request.get(new URL('/captions/notes-to-cuts.vtt', url).href)).text()
  check(/vlogging every day, to be honest/.test(vtt) && (vtt.match(/-->/g) || []).length >= 3, 'the captions do not carry the words spoken in the film')
  check(/Dee Shanell TV and Isa Sung.*\(CC BY\)/.test(await page.locator('.film-credit').textContent()), 'the film\'s footage is not credited under it')
  check(/^WEBVTT/.test(await (await page.request.get(new URL('/captions/notes-to-cuts.vtt', url).href)).text()), 'the film has no captions file')
  check((await page.locator('.watch .dur').textContent()) === '0:52', 'the hero does not give the film\'s length as 0:52')
  const card = page.locator('.film-card'), onPage = page.locator('#film-loop'), opened = page.locator('#film-v')
  await card.scrollIntoViewIfNeeded()
  await page.waitForFunction(() => { const v = document.getElementById('film-loop'); return !v.paused && v.currentTime > 0.3 }, null, { timeout: 10000 })
    .catch(() => errors.push('the film on the page does not play when it is scrolled to'))
  check(await onPage.evaluate(v => v.muted && v.loop && v.currentSrc.endsWith('/film/notes-to-cuts-loop.mp4')), 'the film on the page is not the silent, looping film')
  await card.click()
  await page.waitForFunction(() => { const v = document.getElementById('film-v'); return v.readyState >= 1 && !v.paused }, null, { timeout: 10000 })
    .catch(() => errors.push('the opened film does not play'))
  check(await opened.evaluate(v => v.currentSrc.endsWith('/film/notes-to-cuts.mp4') && !v.muted), 'the opened film is not the film with its sound on')
  check(await opened.evaluate(v => Math.abs(v.duration - 52) < 0.5), `the film is ${await opened.evaluate(v => v.duration)} s long, but the page says 0:52`)
  check(await opened.evaluate(v => v.textTracks.length === 1), 'the opened film has no captions track')
  check(await onPage.evaluate(v => v.paused), 'the film on the page keeps playing under the opened one')
  await page.locator('#film .close').click()
  await page.waitForFunction(() => document.getElementById('film-v').paused, null, { timeout: 5000 })
    .catch(() => errors.push('closing the film does not stop it'))
  await page.waitForFunction(() => !document.getElementById('film-loop').paused, null, { timeout: 5000 })
    .catch(() => errors.push('the film on the page does not carry on after the opened one is closed'))
  await page.mouse.wheel(0, 20000)
  await page.waitForFunction(() => document.getElementById('film-loop').paused, null, { timeout: 5000 })
    .catch(() => errors.push('the film on the page keeps playing after it is scrolled away'))
  await page.close()
}

// the headline stays in its own column: beside the download button on a computer, inside the page on a phone
for (const [width, scheme] of [[320, 'light'], [390, 'light'], [768, 'light'], [901, 'light'], [1181, 'light'], [1280, 'light'], [1440, 'light'], [1920, 'light'], [1440, 'dark']]) {
  const page = await open({ viewport: { width, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' })
  const over = await page.evaluate(() => {
    const h = document.querySelector('.hero h1'), text = document.createRange()
    text.selectNodeContents(h)
    const right = Math.max(text.getBoundingClientRect().right, h.querySelector('.cuts').getBoundingClientRect().right)
    return Math.ceil(right - h.getBoundingClientRect().right)
  })
  check(over <= 0, `at ${width} wide (${scheme}) the headline runs ${over}px out of its column`)
  await page.close()
}

// 7. a phone: nothing pushes the page sideways (the film's notes and the tabs scroll inside their own rows)
for (const width of [320, 390]) {
  const page = await open({ viewport: { width, height: 760 }, isMobile: true, hasTouch: true })
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  check(wide <= 0, `at ${width} wide the page scrolls sideways by ${wide}px`)
  check(await page.locator('.notes').evaluate(c => c.scrollWidth > c.clientWidth), `at ${width} wide the film's notes are not a row to swipe`)
  const film = await page.locator('.film-card').boundingBox()
  check(film.y + film.height <= 760, `at ${width} wide the film is not on the first screen`)
  check(await page.locator('#film-loop').evaluate(v => (v.getAttribute('src') || '').endsWith('-small.mp4')), `at ${width} wide the film is not the light copy`)
  await page.close()
}

await browser.close()
console.log(errors.length ? 'ERRORS\n' + errors.join('\n') : 'no errors')
process.exitCode = errors.length ? 1 : 0
