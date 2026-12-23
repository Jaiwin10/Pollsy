# Pollsy — Your room. Your people.

**Ask the room. Watch it answer.** Type a question on the home page and you have a live poll, with no account. Share one link, QR code or six-letter code, and every answer lands live on each phone, the host's screen and a full-screen presenter view. Build a whole session from polls, quizzes, scales, rankings, word clouds, Q&A and reactions.

> Built with **React + TypeScript (Bun)**, **Go + Gin**, **MongoDB** and **Redis**. All four do real work: MongoDB is the permanent record, Redis drives every live number and every broadcast.

![Landing](docs/screenshots/02-landing-hero.webp)

| The liquid intro | Presenter screen | Audience phone |
|---|---|---|
| ![Intro](docs/screenshots/01-intro-reveal.webp) | ![Presenter](docs/screenshots/30-presenter-live.webp) | ![Phone](docs/screenshots/21-participant-voted.webp) |

| Studio (poll creator) | Control centre | Recap |
|---|---|---|
| ![Studio](docs/screenshots/12-studio.webp) | ![Control](docs/screenshots/13-control-live.webp) | ![Recap](docs/screenshots/15-recap.webp) |

---

## What it does

**The core flow from the brief — create → share → vote → live results — wrapped in a session-first product:**

- **Rooms, not one-off polls.** A room holds a whole run of show. The audience joins once and every question that follows appears on their phone by itself. History, analytics and exports stay with the room.
- **Instant polls:** question and answers on the home page, live in one click. Guest hosts keep their polls for 30 days; signing up (or in) moves everything into the account.
- **Question of the day:** one new question every day on the home page, answered by everyone who visits, with the last result alongside.
- **Polls that close themselves** in an hour, a day or a week, and an *allow several answers* option.
- **Quizzes:** right answers, a timer, up to 1,000 points weighted by speed, and a leaderboard. The answer key never leaves the server until the question closes, timing uses the server clock, and scores are derived from stored answers, so fixing a wrong key re-scores everyone.
- **Share anywhere:** opt-in public results pages (totals only), an embeddable voting widget, and link previews that show the room's own title.
- **Ready for strangers:** password reset by email, account deletion, sign-out on password change, room reporting, and an admin page to take rooms down.
- **Twelve templates** and one-click *Duplicate* to run a session again.
- **Six question types:** quiz, pick one, pick many (with max picks), scale (0–10 with end labels), rank (Borda scoring), word cloud (1–3 entries, moderation, profanity filter).
- **Instant joining:** six-character codes without look-alike characters (`7KQ 4ZP`), QR codes, share links, optional names, rejoin on the same device keeps the same identity (one vote per person per question).
- **Host Studio:** run-of-show list with drag reordering, a type-aware editor that reveals advanced options only when asked (timer, result visibility, anonymity, answer changes), a live phone preview, duplicate/delete, templates for first-time hosts.
- **Control centre:** launch / pause / resume / close / reopen, *next* in one tap, hide results on the big screen, keyboard shortcuts (`N` `P` `C` `H`), live participation meter, presence, Live Pulse, Q&A moderation queue, word hiding.
- **Presenter mode:** a separate read-only screen link (no login on the projector laptop), giant type, QR + code, live headcount, liquid result vessels, floating reactions, spotlighted questions, a burst when a question closes and the winner is stamped as the room’s pick.
- **Audience extras:** live reactions (rate-limited), Q&A with one upvote per person and optional pre-moderation, “you're with 62% of the room” feedback, haptics.
- **Analytics:** per-room recap (joined, engaged %, participation per question, median response time, answers changed, Live Pulse timeline, questions, reactions), a dashboard with an engagement calendar, search and filters, and **CSV exports** (results and raw answers).
- **Optional AI (Google Gemini):** draft activities from a topic or pasted notes, a wording check that flags leading/ambiguous/overlapping questions and suggests a fix, and an AI recap written only from the room's real results. Everything is editable; nothing is saved without the host choosing it. With no API key the product works fully and the AI buttons say they're off.

## The signature: a crowd becomes an answer

The home page is run by a crowd: about 1,100 tiny people on one canvas who scatter from your cursor and run into formation. As you type a question and its answers, they line up as *your* poll. Spin the 3D ring below with your cursor to see crowds form a quiz podium, a scale, a ranking and a word cloud. In a real room the idea becomes literal: the waiting screen and the big screen show one little person for each person who has actually joined.

The earlier liquid intro still opens the site on computers (skippable, shown once, replayable at `/?intro`), and answers are still vessels that fill as votes arrive. See [docs/DESIGN.md](docs/DESIGN.md).

---

## Run it locally

**Prerequisites:** Go 1.26+, Bun 1.4+, MongoDB 7+ running as a replica set, Redis 7+.
(Or skip all of that: `docker compose up --build` runs the whole stack at http://localhost:8080.)

```bash
# 1. MongoDB as a single-node replica set (transactions need one) + Redis
mongod --replSet rs0 --dbpath ./.data/mongo --bind_ip 127.0.0.1 --fork --logpath ./.data/mongod.log
cd backend && go run ./cmd/rsinit && cd ..
redis-server --daemonize yes

# 2. API (port 8080)
cd backend && go run ./cmd/server

# 3. Web app (port 5173, proxies /api and /ws to :8080)
cd frontend && bun install && bun run dev
```

Open http://localhost:5173. Copy `.env.example` to configure; defaults work for local development.

**Production-style single origin:** `bun run build` in `frontend/`, then run the server with `STATIC_DIR=../frontend/dist PUBLIC_URL=http://localhost:8080` and open http://localhost:8080.

### Tests

```bash
cd backend && go test -race ./...             # unit + integration (needs local Mongo replica set + Redis)
cd frontend && bun run test                    # Vitest component/unit tests
cd e2e && bun install && bunx playwright test  # full flow against a running server
k6 run -e BASE_URL=http://localhost:8080 -e VUS=200 loadtest/vote-storm.js
```

## Key decisions (short version)

| Decision | Why |
|---|---|
| **Votes are written to MongoDB first, in a transaction with an outbox “tally event”**, then applied to Redis | A number on screen can never be ahead of the durable record; if Redis is down votes still save. |
| **Redis counters are updated by a Lua script guarded by the event ID (`SADD` then `HINCRBY`)** | Applying the same event twice is a no-op, so retries, reconciliation and crashes can't double count. |
| **Unique index on `(activityId, participantId)` + client request IDs** | Duplicate taps and network retries are recognised and answered idempotently. |
| **Redis Pub/Sub fans events out to every API instance; each event carries a per-room sequence number** | Multiple backend instances work; clients detect gaps and reload an authoritative snapshot instead of trusting a lossy bus. |
| **Live counters can be rebuilt from a MongoDB snapshot at any time** | Redis can be flushed or restarted (free tiers don't persist) without losing a single vote. |
| **One origin: Go serves the built React app** | First-party httpOnly cookies, no CORS in production, WebSockets on the same host. |
| **Participants get a signed per-room token, not an account** | Zero-friction joining with a stable identity for “one vote each”. Limits are documented honestly below. |

Full reasoning: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Measured results

From [docs/TESTING.md](docs/TESTING.md) (all against the real stack on a 4-vCPU container):

| Simulated participants | Voted | Counted exactly once (Redis = MongoDB) | Failed requests | Vote p95 | Vote → live result on socket p95 |
|---|---|---|---|---|---|
| 200 | 200/200 | ✓ | 0 | 15 ms | 107 ms |
| 500 | 500/500 | ✓ | 0 | 37 ms | 102 ms |
| 1,000 | 1,000/1,000 | ✓ | 0 | 501 ms | 788 ms |

Each participant also re-sent the same request (absorbed as a duplicate) and tried a second answer (refused): 0 extra votes counted in every run.

## Documentation

- [Architecture & engineering decisions](docs/ARCHITECTURE.md)
- [API reference (REST + WebSocket)](docs/API.md)
- [MongoDB & Redis design](docs/DATA_MODEL.md)
- [Deployment guide](docs/DEPLOYMENT.md)
- [Testing & verification report](docs/TESTING.md)
- [Design system & creative direction](docs/DESIGN.md)
- [Interview preparation](docs/INTERVIEW_PREP.md)
- [Demo video script](docs/DEMO_SCRIPT.md)

## Project structure

```
backend/            Go service (Gin)
  cmd/server        entry point: HTTP, WebSockets, background workers
  cmd/rsinit        initialise a local MongoDB replica set
  internal/api      routes, middleware (auth, CSRF origin guard, rate limits, CSP), handlers
  internal/service  business logic: rooms, activities, vote pipeline, reconciler, Q&A, analytics, AI
  internal/tally    pure voting rules: validation, contributions, results (unit tested)
  internal/store    MongoDB repositories, indexes, transactions
  internal/live     Redis: Lua counters, Pub/Sub, presence, rate limiting, locks
  internal/ws       WebSocket hub: fan-out, role filtering, heartbeats, backpressure
  internal/ai       Gemini client (structured JSON output)
frontend/           React + TypeScript app built with Bun + Vite
  src/pages         Landing, Join, Participant, Present, Auth, Dashboard, Studio, Control, Recap
  src/components    fluid simulation, liquid intro, results vessels, UI kit
  src/lib           API client, live-room sync hook, auth, types
e2e/                Playwright end-to-end tests
loadtest/           k6 load test
docs/               documentation, screenshots, load-test outputs
```

## Honest limitations

- **Anonymous identity is per browser.** A participant who clears storage or opens a private window can join again and vote again. Rate limits, per-room tokens and optional “ask for names” reduce abuse; true one-person-one-vote needs sign-in, which would defeat instant joining. For high-stakes votes, require names and review the answer CSV.
- **Per-IP limits are deliberately generous** because a whole venue often shares one NAT address; abuse protection relies mainly on per-participant limits.
- **The rate limiter fails open** if Redis is unreachable (availability over strictness); this is logged.
- **Free hosting tiers sleep.** On Render's free plan the first request after idle takes ~1 minute; warm it up before a live session or use a paid instance.
- **Load tests ran on a single machine** (load generator and server on the same 4 vCPUs), so the numbers are conservative but not a substitute for a test in the target environment.
- **AI output can still be imperfect** despite strict prompts and server-side validation; every suggestion is a draft the host must accept.
