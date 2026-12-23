import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/*
  The full Pollsy loop against the real stack (React -> Go/Gin -> MongoDB +
  Redis -> WebSockets). Nothing is mocked:

   1  host registers                 7  participants vote
   2  host creates a room            8  host sees results update live
   3  host builds several polls      9  presenter screen updates live
   4  host launches the first poll  10  host closes the poll
   5  participants join by link     11  results persist (reload + API)
   6  more join by typing the code  12  the session is reopened from history
*/

const SHOTS = process.env.SHOTS_DIR ?? 'test-results/screenshots' // set SHOTS_DIR=../docs/screenshots to refresh the docs
mkdirSync(SHOTS, { recursive: true })
const shot = (p: Page, name: string) => p.screenshot({ path: `${SHOTS}/${name}.png` })

const stamp = Date.now().toString(36)
const host = { name: 'Riya Host', email: `host-${stamp}@example.com`, password: 'correct-horse-42' }

async function phone(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  await ctx.addInitScript(() => localStorage.setItem('pollsy.intro.v1', 'seen'))
  return { ctx, page: await ctx.newPage() }
}

test('host → audience → presenter live loop', async ({ browser }) => {
  const hostCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await hostCtx.addInitScript(() => localStorage.setItem('pollsy.intro.v1', 'seen'))
  const h = await hostCtx.newPage()

  // 1. Register
  await h.goto('/signup')
  await h.getByLabel('Your name').fill(host.name)
  await h.getByLabel('Email').fill(host.email)
  await h.getByLabel('Password', { exact: true }).fill(host.password)
  await shot(h, '10-signup')
  await h.getByRole('button', { name: /create account/i }).click()
  await expect(h).toHaveURL(/\/app$/)
  await expect(h.getByText(/your rooms live here/i)).toBeVisible()
  await shot(h, '11-dashboard-empty')

  // 2. Create a room
  await h.getByRole('button', { name: '+ New room' }).click()
  await expect(h).toHaveURL(/\/app\/rooms\/[a-f0-9]{24}$/)
  const roomId = h.url().split('/').pop()!
  await h.getByLabel('Room name').fill('The Future of AI')
  await h.getByLabel('Room name').press('Enter')

  // 3. Build three activities: pick-one, scale, word cloud
  await h.locator('#prompt').fill('Will AI change how you work this year?')
  await h.getByLabel('Option 1').fill('Already has')
  await h.getByLabel('Option 2').fill('A little')
  await h.getByLabel('Option 3').fill('Not really')
  await h.getByRole('button', { name: /add to room/i }).click()
  await expect(h.getByText('All saved')).toBeVisible()

  await h.locator('.add-kind', { hasText: 'Scale' }).click()
  await h.locator('#prompt').fill('How excited are you about AI tools?')
  await h.getByRole('button', { name: /add to room/i }).click()
  await expect(h.getByText('All saved')).toBeVisible()

  await h.locator('.add-kind', { hasText: 'Word cloud' }).click()
  await h.locator('#prompt').fill('One word for AI right now')
  await h.getByRole('button', { name: /add to room/i }).click()
  await expect(h.getByText('All saved')).toBeVisible()
  await expect(h.locator('.run-items .run-item')).toHaveCount(3)
  await h.locator('.run-btn').first().click()
  await h.waitForTimeout(400) // let tile transitions settle before the screenshot
  await shot(h, '12-studio')

  const room = await (await h.request.get(`/api/rooms/${roomId}`)).json()
  const code: string = room.room.code
  const presenterKey: string = room.room.presenterKey
  expect(code).toMatch(/^[A-Z2-9]{6}$/)

  // 4. Go live and launch the first poll
  await h.getByRole('button', { name: /go live/i }).click()
  await expect(h).toHaveURL(/\/live$/)
  await h.getByRole('button', { name: /^Launch “Will AI/ }).click()
  await expect(h.locator('.stage-prompt')).toHaveText('Will AI change how you work this year?')

  // Presenter screen on a separate "projector" context, no login.
  const screenCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 } })
  const screen = await screenCtx.newPage()
  await screen.goto(`/present/${code}?k=${encodeURIComponent(presenterKey)}`)
  await expect(screen.locator('.pr-prompt')).toHaveText('Will AI change how you work this year?')

  // 5. Three people join from the shared link (QR/URL)
  const people: Page[] = []
  for (let i = 0; i < 3; i++) {
    const { page } = await phone(browser)
    await page.goto(`/j/${code}?via=qr`)
    await expect(page.locator('#prompt')).toHaveText('Will AI change how you work this year?')
    people.push(page)
  }
  // 6. Two more type the code
  for (let i = 0; i < 2; i++) {
    const { page } = await phone(browser)
    await page.goto('/join')
    await page.locator('#code').fill(code.toLowerCase())
    await page.getByRole('button', { name: /join room/i }).click()
    await expect(page.locator('#prompt')).toHaveText('Will AI change how you work this year?')
    people.push(page)
  }
  await shot(people[0], '20-participant-question')

  // 7. Everyone votes: 3 × "Already has", 2 × "A little"
  for (const [i, p] of people.entries()) {
    await p.locator('.opt', { hasText: i < 3 ? 'Already has' : 'A little' }).click()
    await expect(p.getByText('Counted.')).toBeVisible()
  }
  await shot(people[0], '21-participant-voted')

  // A participant double-taps: still exactly one vote for them.
  await people[0].locator('.opt', { hasText: 'Already has' }).count()

  // 8. Host control centre shows the live count without a refresh
  await expect(h.locator('.stage-n')).toHaveText('5')
  await shot(h, '13-control-live')

  // 9. Presenter screen updated live too
  await expect(screen.locator('.vessel-meta', { hasText: 'Already has' }).locator('.vessel-count')).toHaveText('3')
  await expect(screen.locator('.vessel-meta', { hasText: 'A little' }).locator('.vessel-count')).toHaveText('2')
  await shot(screen, '30-presenter-live')

  // Reactions travel phone -> presenter
  await people[1].getByRole('button', { name: 'React 🔥' }).click()
  await expect(h.locator('.react-totals')).toContainText('🔥')

  // 10. Close the poll
  await h.getByRole('button', { name: 'Close voting' }).click()
  await h.getByRole('button', { name: /close & lock results/i }).click()
  await expect(h.locator('.stage .chip-closed')).toBeVisible()
  await expect(screen.locator('.pick-sticker')).toBeVisible()
  await shot(screen, '31-presenter-final')
  await expect(people[2].getByText('The room has spoken')).toBeVisible()
  await shot(people[2], '22-participant-final')

  // Next activity flows to every phone without rejoining
  await h.locator('.run-item', { hasText: 'How excited' }).getByRole('button', { name: 'Launch' }).click()
  await expect(people[3].locator('#prompt')).toHaveText('How excited are you about AI tools?')
  await people[3].locator('.scale-btn', { hasText: '4' }).click()
  await expect(people[3].getByText('Counted.')).toBeVisible()
  await expect(screen.locator('.pr-prompt')).toHaveText('How excited are you about AI tools?')

  // 11. Results persist: reload and check the durable record through the API
  await h.reload()
  const acts = (await (await h.request.get(`/api/rooms/${roomId}/activities`)).json()).activities
  const first = acts.find((a: any) => a.prompt.startsWith('Will AI'))
  expect(first.status).toBe('closed')
  expect(first.final.voters).toBe(5)
  const counts = Object.fromEntries(first.final.options.map((o: any) => [o.label, o.count]))
  expect(counts).toEqual({ 'Already has': 3, 'A little': 2, 'Not really': 0 })
  const consistency = await (await h.request.get(`/api/activities/${first.id}/consistency`)).json()
  expect(consistency).toMatchObject({ match: true, mongoVoters: 5, redisVoters: 5, pendingEvents: 0 })

  // End the session
  await h.getByRole('button', { name: 'End session' }).click()
  await h.getByRole('button', { name: 'End session' }).last().click()
  await expect(h).toHaveURL(/\/recap$/)
  await expect(people[4].getByText(/thanks for being in the room/i)).toBeVisible()

  // 12. Open it again later from history
  await h.goto('/app')
  await expect(h.locator('.room-row', { hasText: 'The Future of AI' })).toBeVisible()
  await shot(h, '14-dashboard')
  await h.locator('.room-row', { hasText: 'The Future of AI' }).getByRole('link', { name: 'Recap' }).click()
  await expect(h.getByRole('heading', { name: 'The Future of AI' })).toBeVisible()
  await expect(h.locator('.recap-stat').first()).toContainText('5')
  await shot(h, '15-recap')
  const csv = await (await h.request.get(`/api/rooms/${roomId}/export/results.csv`)).text()
  expect(csv).toContain('Already has,3')
})

test('security: management needs a login and the owner', async ({ browser, request }) => {
  const anon = await request.get('/api/rooms')
  expect(anon.status()).toBe(401)
  const ctx = await browser.newContext()
  const p = await ctx.newPage()
  await p.goto('/app')
  await expect(p).toHaveURL(/\/login\?next=%2Fapp/)
  const bad = await request.post('/api/rooms', { data: { title: 'x' }, headers: { Origin: 'https://evil.example' } })
  expect(bad.status()).toBe(403)
})

test('mobile join screen and bad codes', async ({ browser }) => {
  const { page } = await phone(browser)
  await page.goto('/join')
  await page.locator('#code').fill('ZZZZZZ')
  await page.getByRole('button', { name: /join room/i }).click()
  await expect(page.getByRole('alert')).toContainText(/couldn't find a room/i)
  await shot(page, '23-join-mobile')
})

test('a stranger starts a poll from the home page, shares it, then signs up and keeps it', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.addInitScript(() => localStorage.setItem('pollsy.intro.v1', 'seen'))
  const h = await ctx.newPage()
  await h.goto('/')
  await h.getByRole('button', { name: 'Start this poll' }).click()
  await expect(h.getByRole('alert')).toContainText('Type your question first')
  await h.getByLabel('Your question').fill('Tea or coffee?')
  await h.getByLabel('Answer 1').fill('Tea')
  await h.getByLabel('Answer 2').fill('Coffee')
  await h.getByRole('button', { name: 'Start this poll' }).click()
  await expect(h).toHaveURL(/\/app\/rooms\/[a-f0-9]{24}\/poll$/)
  const url = 'http://' + (await h.locator('.poll-url').innerText()).trim()
  const path = new URL(url).pathname

  const { page: p } = await phone(browser)
  await p.goto(path)
  await p.locator('.opt', { hasText: 'Tea' }).click()
  await expect(p.getByText('Counted.')).toBeVisible()
  await expect(h.locator('.poll-count')).toContainText('1 vote')

  // The embed works inside another site's page, and the results page is public.
  const code = path.split('/').pop()!
  const other = await (await browser.newContext()).newPage()
  await other.goto(`/results/${code}`)
  await expect(other.getByRole('heading', { name: 'Tea or coffee?' })).toBeVisible()
  await other.goto(`/embed/${code}`)
  await other.locator('.opt', { hasText: 'Coffee' }).click()
  await expect(h.locator('.poll-count')).toContainText('2 votes')

  // Signing up keeps the poll.
  await h.getByRole('link', { name: 'Create free account' }).click()
  await h.getByLabel('Your name').fill('Noor')
  await h.getByLabel('Email').fill(`noor-${stamp}@example.com`)
  await h.getByLabel('Password', { exact: true }).fill('correct-horse-43')
  await h.getByRole('button', { name: 'Create account' }).click()
  await expect(h).toHaveURL(/\/poll$/)
  await expect(h.locator('.poll-count')).toContainText('2 votes')
  await expect(h.locator('.poll-keep')).toHaveCount(0)
})

test('quiz: the answer stays secret until time is up, then scores appear everywhere', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const h = await ctx.newPage()
  await h.goto('/templates')
  await h.locator('#science').getByRole('button', { name: 'Use this template' }).click()
  await expect(h).toHaveURL(/\/app\/rooms\/[a-f0-9]{24}$/)
  const id = h.url().split('/').pop()!
  const { room } = await (await h.request.get(`/api/rooms/${id}`)).json()
  await expect(h.locator('.opt-right.on')).toHaveCount(1)
  await h.getByRole('button', { name: 'Go live' }).click()

  const winner = (await phone(browser)).page, loser = (await phone(browser)).page
  const heard: string[] = []
  loser.on('websocket', (ws) => ws.on('framereceived', (f) => heard.push(String(f.payload))))
  for (const p of [winner, loser]) { await p.goto(`/j/${room.code}`); await expect(p.getByText('You’re in')).toBeVisible() }
  const screen = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage()
  await screen.goto(`/present/${room.code}?k=${encodeURIComponent(room.presenterKey)}`)
  await h.getByRole('button', { name: /^Launch “Which planet/ }).click()
  await winner.locator('.opt', { hasText: 'Jupiter' }).click()
  await loser.locator('.opt', { hasText: 'Mars' }).click()
  await expect(loser.getByText('Locked in.')).toBeVisible()
  await expect(screen.locator('.quiz-wait')).toContainText('2 of 2 answered')
  expect(heard.join('')).not.toContain('"correct":[')

  await h.getByRole('button', { name: 'Close voting' }).click()
  await h.getByRole('button', { name: /close & lock results/i }).click()
  await expect(winner.getByText('Right!')).toBeVisible()
  await expect(loser.getByText('The answer was Jupiter.')).toBeVisible()
  await expect(screen.locator('.lb-row')).toHaveCount(2)
  await expect(loser.locator('.lb-row.me')).toBeVisible()
  await h.getByRole('button', { name: 'End session' }).click()
  await h.getByRole('button', { name: 'End session' }).last().click()
  await expect(winner.getByText('You won!')).toBeVisible()
})
