# Architecture

Pollsy is a **modular monolith**: one Go service with clear internal layers, MongoDB as the source of truth and Redis as the real-time engine. It scales horizontally (stateless instances coordinated through Redis) without the operational cost of microservices.

```mermaid
flowchart LR
  subgraph Clients
    P[Audience phones<br/>React]
    H[Host control centre<br/>React]
    S[Presenter screen<br/>React]
  end
  subgraph API["Go service (Gin) — N instances"]
    R[REST handlers<br/>auth · validation · rate limits]
    SV[Service layer<br/>rooms · activities · vote pipeline]
    W[WebSocket hub<br/>role filtering · heartbeats]
    BG[Workers<br/>reconciler · timers · watchdog · pulse]
  end
  M[(MongoDB<br/>source of truth)]
  RD[(Redis<br/>counters · Pub/Sub · presence · limits)]
  G[[Gemini API<br/>optional]]

  P & H & S -- HTTPS --> R
  P & H & S <-- WebSocket --> W
  R --> SV
  SV -- transactions --> M
  SV -- Lua scripts --> RD
  SV -- PUBLISH --> RD
  RD -- PSUBSCRIBE --> W
  BG --> M & RD
  SV -.-> G
```

## Layers

| Layer | Package | Responsibility |
|---|---|---|
| Presentation | `frontend/` | Three experiences (participant, host, presenter) sharing one design system and one live-sync hook (`useLiveRoom`). |
| Transport | `internal/api`, `internal/ws` | Gin routes, JSON validation (unknown fields rejected), auth middleware, origin guard, rate limits, body limits, security headers; WebSocket upgrade with origin check and role auth. |
| Business logic | `internal/service` | Room/activity lifecycle, the vote pipeline, reconciliation, Q&A, reactions, analytics, AI. |
| Domain rules | `internal/tally` | Pure functions: validate activities and answers, convert answers into counter deltas, build results. No I/O, fully unit tested. |
| Data access | `internal/store`, `internal/live` | MongoDB repositories/transactions/indexes; Redis Lua scripts, Pub/Sub, presence, locks, rate limits. |

## Why Go + Gin

- Goroutines make the concurrent parts natural: one goroutine pair per socket, background workers, a Pub/Sub consumer, timers for debouncing — with a tiny memory footprint (a 36 MB static binary, distroless image).
- Gin is a thin, fast router with good middleware ergonomics; everything interesting lives in plain Go packages that don't depend on Gin, so the business logic is testable without HTTP.
- Strong typing, `-race` detection (it found a real bug — see below) and a single binary to deploy.

## The vote pipeline

The hard problem: *every* vote must be counted exactly once in the final result, live counters must be fast, and nothing may be lost if Redis or the process fails between steps. Distributed exactly-once delivery isn't something to claim; instead the design makes every step **idempotent** and **recoverable**.

```mermaid
sequenceDiagram
  participant C as Phone
  participant A as API
  participant M as MongoDB
  participant R as Redis
  participant W as WS hub (all instances)

  C->>A: POST /live/activities/:id/votes {payload, requestId}
  A->>A: validate token, room, status, timer, payload
  A->>M: TRANSACTION: upsert vote (unique activity+participant)<br/>+ insert tally_event {id, delta, pending}
  M-->>A: committed
  A-->>C: 201 accepted (or 200 duplicate/unchanged, 409 already voted)
  A->>R: EVAL apply.lua(eventId, delta)  — SADD guard, HINCRBY
  A->>M: mark event applied
  A->>R: PUBLISH results (debounced ~120 ms, full snapshot + seq)
  R-->>W: message on pollsy:room:<id>:events
  W-->>C: results (filtered by role/visibility)
```

1. **Validation** happens before anything touches the database: participant token signature and room, activity status (`live`, not paused/closed), server-side timer, and the answer itself (`tally.NormalizePayload`: option IDs exist, picks within limits, ranking is a permutation, scale in range, words cleaned and filtered). Answers are canonicalised so equal answers compare equal.
2. **Durable write first.** In one MongoDB transaction (majority write concern) the vote is inserted or updated and a **tally event** is written containing the *exact counter delta* (e.g. `{"_n":1,"o:abc":1}` for a new vote, `{"o:abc":-1,"o:def":1}` for a changed one).
   - The unique index on `(activityId, participantId)` guarantees one vote per person per question even under concurrent requests.
   - The client sends a random `requestId` per answer and **reuses it on retry**. If the stored vote has that `requestId`, the server answers `duplicate` with the stored result and writes nothing.
   - Changing an answer is allowed only if the host enabled it; the update is guarded by a revision number.
3. **Apply to Redis exactly once.** A Lua script runs atomically in Redis:
   ```lua
   if redis.call('HEXISTS', counts, '_ready') == 0 then return -1 end  -- counters missing → rebuild
   if redis.call('SADD', applied, eventId) == 0 then return 0 end     -- already applied → no-op
   for field, delta in pairs(delta) do redis.call('HINCRBY', counts, field, delta) end
   ```
   Because the guard and the increments are one atomic script, applying an event twice is harmless.
4. **Mark applied** in MongoDB. If this fails, the reconciler will re-apply — and the guard drops it.
5. **Broadcast** a debounced *full* results snapshot over Redis Pub/Sub. Snapshots (not increments) mean a client that misses a message is corrected by the next one.

### Failure handling

| Failure | What happens |
|---|---|
| Duplicate request / double tap | Same `requestId` → `duplicate`, nothing new written. Concurrent first votes race on the unique index; the loser retries and sees the winner's vote. |
| Redis down while voting | The transaction still commits; the apply fails and the event stays `pending`. The participant sees “Counted.” Live numbers pause; snapshots fall back to counting from MongoDB (marked *degraded*). |
| Process crashes after commit, before Redis | Event remains `pending`; the **reconciler** (every 2 s, any instance) re-applies events older than 2 s. Idempotent. |
| Redis restarted / flushed / evicted | The apply script sees no `_ready` marker and the service **rebuilds** the counters (below), then continues. A watchdog also compares Redis and MongoDB voter counts for live activities every 30 s and rebuilds on a persistent mismatch. |
| MongoDB unavailable | Votes are rejected with a clear 503 message; nothing reaches Redis, so the screen never shows a vote that isn't saved. |
| Pub/Sub message lost / socket dropped | Every event carries a per-room sequence number. Clients reload the authoritative snapshot on any gap, on reconnect (with jittered backoff), and poll it every 5 s while disconnected. When the hub's own Pub/Sub connection is re-established it tells every client to resync. |
| Slow client | The hub never blocks a room on one socket: a full send buffer closes that socket; the client reconnects and reloads its snapshot. |
| Timer expiry | A worker closes expired activities with a conditional update (`status: live, deadline <= now`), so multiple instances can run it safely. The vote endpoint also rejects late votes itself. |

### Rebuilding counters correctly

Rebuilding from MongoDB while votes keep arriving is subtle: a vote committed *after* the snapshot but applied to the *old* hash just before the swap would be lost. The rebuild therefore:

1. takes a short Redis lock for that activity,
2. reads **all votes and all tally-event IDs from one MongoDB snapshot** (`readConcern: snapshot` transaction),
3. atomically replaces the counter hash *and* the applied-ID set with those values (Lua),
4. re-applies every event that was **not** in the snapshot (each guarded by its ID).

Any event is therefore either inside the snapshot (and its ID is in the set, so it can't be applied again) or applied afterwards exactly once. The integration test `TestCountersRebuiltAfterRedisDataLoss` deletes the counters mid-poll and verifies the final numbers.

### Final results

Closing an activity computes the final results **from MongoDB** (the votes collection), stores them on the activity document, and realigns the Redis counters if they drifted (logged). History, recaps and CSV exports always come from MongoDB.

## Real-time delivery

- **One WebSocket per screen**: `/ws/:code?role=participant|presenter|host`. Participants authenticate with their signed room token, presenter screens with a revocable presenter key (or the owner's session), hosts with their session cookie. `Origin` is checked on upgrade.
- **Hello first:** the client is registered with the hub *before* its snapshot is computed, so no event can fall between the two; the client ignores events whose sequence number isn't newer than the snapshot's and applies buffered ones after it.
- **Fan-out across instances:** every instance `PSUBSCRIBE`s `pollsy:room:*:events`; whichever instance accepted a vote publishes, and every instance forwards to its local sockets.
- **Role filtering in the hub:** hosts see everything; participants receive full results only when the activity's visibility allows it (otherwise just the answer count); presenter screens get stripped results when the host hides them; pending/hidden Q&A goes only to hosts (others receive a `noop` with the same sequence number so their sequence stays contiguous).
- **Coalescing:** results (~120 ms), presence (~600 ms), join announcements (~500 ms), reactions (~250 ms) and the Live Pulse (3 s) are batched. Without this, 1,000 people joining at once means ~1,000,000 messages; with it the 1,000-participant load test delivered ~18,000.
- **Heartbeats:** server pings every 25 s (read deadline 70 s); clients send an app-level ping every 20 s that also refreshes presence.

## Presence

A sorted set per room scored by last-seen time, plus a per-participant open-socket counter (so two tabs count as one person and closing one doesn't mark them offline). “Online” = seen in the last 45 s; stale members are pruned on read. Peak concurrency is stored on the room.

## Security

- Passwords: bcrypt (cost 12); login timing equalised for unknown emails; email normalised; uniform error message.
- Sessions: HS256 JWT in an `HttpOnly`, `Secure` (production), `SameSite=Lax` cookie; `JWT_SECRET` required in production.
- CSRF defence in depth: SameSite cookies, JSON-only bodies (415 otherwise), and an Origin allow-list on state-changing requests (403 otherwise).
- Authorization: every host route loads the room and checks ownership; participant tokens are bound to one room; votes for another room's activity are refused.
- Validation: unknown JSON fields rejected; strict length/format rules; text cleaned of control characters; word-cloud profanity filter plus live host moderation.
- Limits: request bodies (64 KB), per-IP API/auth/join limits, per-participant vote/reaction/question limits, hourly AI limit per host — all in Redis.
- Headers: CSP (no inline scripts), HSTS (production), nosniff, frame and referrer policies. No secrets in the frontend bundle; the Gemini key stays on the server.
- Logs: structured JSON with request IDs; query strings (which can contain tokens) are never logged.

## The Live Pulse

Votes, joins, questions and reactions are counted in memory per 10-second bucket and flushed every 3 s with additive `$inc` upserts into MongoDB (durable timeline for recaps) and published as increments for live sparklines. Additive increments make it safe for several instances to flush independently.

## AI (optional)

`internal/ai` asks Gemini for **structured JSON** (`responseSchema`) and the service re-validates every suggestion with the same rules as human input, dropping anything invalid. The model can never change an activity's type or settings in the wording check, user text is fenced as content in prompts, and insights receive only aggregated results (no names). AI endpoints are rate-limited per host and return a clear “AI is off” error without a key.

## Bugs found by testing (and fixed)

- **`send on closed channel` panic under 500 concurrent sockets** — the hub copied a room's client list and delivered to a socket that was being torn down. Fixed with a per-client mutex/closed flag and a recover around dispatch; verified with the race detector and the 500/1,000 load tests.
- **O(N²) join broadcasts** dropped slow sockets at 1,000 participants; fixed by coalescing.
- **Upvote transaction reused after a duplicate-key abort** (MongoDB aborts the whole transaction on that error); fixed by checking first and treating the race as “already upvoted”.
- **Per-IP limits too strict for a shared venue NAT**; raised, with per-participant limits doing the real work.
