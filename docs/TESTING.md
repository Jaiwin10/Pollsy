# Testing & verification report

Everything below ran against the **real stack** — Go/Gin server, MongoDB 8.0.4 (single-node replica set), Redis, built React app — on a 4-vCPU Linux container (Intel Xeon @ 2.3 GHz). No mocked backends, no simulated results. Date: 30 November 2026 (re-run in full after renaming the project to Pollsy).

## Summary

| Suite | Tool | Result |
|---|---|---|
| Backend unit + integration | `go test -race ./...` | **25 tests passed**, 0 failed, 0 skipped |
| Frontend unit/component | Vitest + Testing Library | **12 tests passed** |
| End-to-end | Playwright 1.63 (Chromium) | **3 tests passed** (incl. the 12-step live flow with 5 phones, a presenter screen and a host) |
| Load | k6 0.57 | **200 / 500 / 1,000** simultaneous participants: every vote counted exactly once, 0 failed requests |
| Production smoke | static binary, `APP_ENV=production` | refuses to start without `JWT_SECRET`; CSP/HSTS/nosniff/frame headers; `HttpOnly; Secure; SameSite=Lax` cookie |

## Public launch (23 December 2026)

- Backend: all suites pass with `-race`, including new tests for quiz secrecy and scoring, guest merge and expiry, single-use password reset, public results, take-downs, embed headers, link-preview escaping and CSV formula injection.
- End to end: 5 Playwright tests, two of them new (a stranger's instant poll through to signing up; a quiz checked at WebSocket level for leaks).
- Quiz burst: 500 players fetched their rank within a second of a question closing: 500 unique ranks, p50 7 ms, p95 12 ms.
- Vote storm: 500 of 500 votes counted once, 0 failed requests.
- Home page in Chromium: 61 fps on desktop and 60 fps at 4× CPU slowdown; layout shift 0.001.

These ran on a 4-vCPU machine, not on Render. Real email delivery and AI-written quizzes are covered with fakes only.

## Backend tests (`backend/`)

`internal/tally` (pure rules): activity validation (11 cases), answer validation for every kind (17 cases incl. duplicates, unknown options, out-of-range scale, bad ranking, profanity, symbols), canonical forms, rank Borda deltas when an answer changes, scale averages, word-cloud hiding and ordering.

`internal/service` (against MongoDB + Redis):

| Test | Proves |
|---|---|
| `TestAuth` | email normalisation, bcrypt hashing, duplicate email, weak password, wrong password, unknown email, token round-trip, tampered token, host token rejected as participant token |
| `TestOwnership` | another host can't control, report on or delete your room |
| `TestVoteLifecycleAndPolicies` | no votes on drafts; first vote accepted; **retry with same request ID is a no-op**; locked answers can't change; invalid options and malformed request IDs rejected; paused → refused; resume; close computes final results; votes after close refused; **cross-room votes refused** |
| `TestVoteChangeMovesCounts` | changing an answer four times moves the vote; voter count stays 1; Redis = MongoDB |
| `TestConcurrentVotingWithDuplicates` | **200 participants vote at once, each request sent twice concurrently** → exactly 200 accepted, exact 67/67/66 distribution, Redis = MongoDB |
| `TestCountersRebuiltAfterRedisDataLoss` | counters deleted mid-poll → rebuilt from MongoDB on the next vote; 10 + 5 votes all counted |
| `TestVotesSurviveRedisOutage` | Redis unreachable: 8 votes still accepted and left pending; reconciler (run twice) applies them exactly once |
| `TestApplyEventIsIdempotent` | re-applying a tally event three times changes nothing |
| `TestTimerExpiryClosesActivity` | late vote refused by the server clock; timer worker closes the activity with final results |
| `TestLaunchingNextClosesCurrent` | one activity runs at a time; room goes live on launch |
| `TestEditingLockedAfterVotes` | options can't be removed after answers exist; rewording is allowed |
| `TestParticipantVisibility` | `on_close` results hidden from participants until close, own vote still shown, host always sees results |
| `TestQuestionsAndModeration` | text cleaning, no self-upvotes, repeated upvotes count once, hidden questions can't be upvoted, moderated rooms hold questions, participants never see pending/hidden ones |
| `TestJoinRules` | unknown code, codes with spaces/dashes, rejoin keeps identity, required names, ended rooms return 410 |
| `TestReportAndCSV` | joined/engaged/engagement rate, scale average, participation, CSV export |
| `TestAIOffByDefault`, `TestAIDraftDropsInvalidSuggestions`, `TestAIImproveKeepsKindAndSettings` | with a fake model: AI off without a key; invalid model output is dropped; topic text is fenced as content; the model can't change the activity type or host settings |

`internal/api` (real HTTP + WebSockets via `httptest`):

| Test | Proves |
|---|---|
| `TestAuthAndGuards` | 401 without a session; unknown JSON fields rejected; register/me; password hash never serialised; **cross-site POST → 403**; form POST → 415; oversized body → 413; logout ends the session |
| `TestLiveLoopOverWebSockets` | presenter and participant sockets receive `hello` snapshots; wrong presenter key → 403; **foreign Origin refused**; a vote reaches the presenter with the distribution and the participant with only the count (`on_close` visibility); events carry sequence numbers; a reaction over the socket arrives as a burst |

## End-to-end (`e2e/`, Playwright)

`host → audience → presenter live loop`, exactly the requested flow, all through the UI:

1. Host registers (sign-up form) → 2. creates a room → 3. builds three activities in the Studio (pick one, scale, word cloud) → 4. goes live and launches the first → 5. **three phones join via the shared URL** → 6. **two more type the code** → 7. all five vote (3 / 2 split) → 8. the control centre shows `5` answered without refresh → 9. the **presenter screen** (separate browser context, no login) shows 3 and 2 → a reaction travels phone → host → 10. host closes the poll; presenter shows *ROOM’S PICK*; phones show *The room has spoken* → the next activity appears on phones without rejoining and accepts a vote → 11. after a reload, the API shows final results `{Already has: 3, A little: 2, Not really: 0}` and the consistency endpoint reports `match: true, mongoVoters: 5, redisVoters: 5, pendingEvents: 0` → host ends the session; phones show the thank-you screen → 12. the room is reopened from the dashboard history; the recap shows 5 joined; the results CSV contains `Already has,3`.

Also: `security` (management redirects to login, API 401, cross-site 403) and `mobile join screen and bad codes`.

Screenshots from these runs are in [`docs/screenshots/`](screenshots/).

## Load testing (`loadtest/vote-storm.js`, k6)

Each virtual user behaves like one phone: joins by code (no account), opens a WebSocket and waits for the snapshot, votes, **re-sends the identical request** (network retry), then tries a **different** answer on a poll that forbids changes, and records how long until a `results` event arrives on its socket. Teardown asks the server whether Redis matches MongoDB. All traffic came from one IP — the “whole venue behind one Wi-Fi NAT” case.

| Metric | 200 | 500 | 1,000 |
|---|---|---|---|
| Participants who voted | 200 / 200 | 500 / 500 | 1,000 / 1,000 |
| Votes accepted | 200 | 500 | 1,000 |
| Duplicate requests absorbed | 200 | 500 | 1,000 |
| Second answers refused (409) | 200 | 500 | 1,000 |
| **Extra votes counted** | **0** | **0** | **0** |
| Redis voters / MongoDB voters | 200 / 200 ✓ | 500 / 500 ✓ | 1,000 / 1,000 ✓ |
| Pending tally events after run | 0 | 0 | 0 |
| Failed HTTP requests | 0 % (0 / 807) | 0 % (0 / 2,007) | 0 % (0 / 4,007) |
| Vote request p50 / p95 | 6 ms / 15 ms | 13 ms / 37 ms | 219 ms / 501 ms ¹ |
| Vote → live `results` on socket p50 / p95 | 11 ms / 107 ms | 29 ms / 102 ms | 484 ms / 788 ms |
| WebSocket connect + snapshot p95 | 159 ms | 385 ms | 660 ms |
| WebSocket messages delivered | ≈3 k | ≈7.0 k | ≈18.3 k |
| Sockets dropped as slow consumers | 0 | 0 | 0 |
| Overall throughput (incl. joins + sockets) | 85 req/s | 205 req/s | 389 req/s |

¹ The script sets a 500 ms p95 target for vote requests; the 1,000-participant run came in 1 ms over it. Every vote was still accepted and counted. Latency varies run to run because k6, the server, MongoDB and Redis share the same 4 vCPUs (an earlier run of the same test measured 396 ms).

Raw k6 output: [`docs/loadtest-results/`](loadtest-results/). The load generator ran on the same 4 vCPUs as the server, MongoDB and Redis, so these numbers are conservative.

### What load testing found (and what changed)

1. **Crash at 500 sockets** — `panic: send on closed channel` in the WebSocket hub (delivery racing a disconnect). Fixed with a per-client lock and closed flag plus a recover around dispatch; the server was then load-tested under `go build -race` with **zero data races reported**.
2. **Per-IP limits too strict for a shared NAT** — 500 phones behind one IP hit the join/API limits. Defaults raised (join 1,500/min, API 6,000/min per IP); per-participant limits (votes, reactions, questions) still apply.
3. **O(N²) join broadcasts** — at 1,000 participants, every join announcement went to every socket (~155 k messages in one run) and 399 slow sockets were dropped before voting; only 612 of 1,000 got to vote (all 612 counted correctly). Join announcements are now coalesced per room: **~18 k messages, 0 drops, 1,000 / 1,000 voted**.

### Reproduce

```bash
k6 run -e BASE_URL=http://localhost:8080 -e VUS=200 loadtest/vote-storm.js
```

Wait about a minute between runs from the same machine so the per-IP rate-limit windows reset.

## Not covered / limitations of the testing

- No multi-instance load test (the design supports it via Redis Pub/Sub; the WebSocket test covers a single instance).
- No test against the deployed Render/Atlas environment from this build machine (see the deployment guide for the commands to run after deploying).
- Gemini itself isn't called in tests (no API key here); AI behaviour is tested with a fake model that returns representative and malformed JSON.
- Visual regressions are reviewed through screenshots, not pixel-diffed.
