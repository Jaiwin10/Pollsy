# Interview preparation

Know these cold. Each answer is short enough to say out loud; follow-ups show depth.

## The 30-second pitch

“Pollsy is a real-time audience engagement platform. A host builds a room of activities — polls, rankings, scales, word clouds, Q&A — shares one code, and the audience answers from their phones while results update live on every screen. It's React and TypeScript on the front, Go with Gin on the back, MongoDB as the permanent record and Redis driving everything live. The interesting part is the vote pipeline: every vote is durable before it's shown, counted exactly once even with retries and failures, and the live counters can rebuild themselves from MongoDB.”

## Architecture questions

**Why Go and Gin?** Concurrency is the core of the product — thousands of sockets, background workers, debouncing timers. Goroutines make that cheap and readable. Gin is a thin router; the business logic is plain Go packages that don't import Gin, so it's testable without HTTP. Single static binary, small memory footprint, and the race detector found a real bug.

**Why both MongoDB and Redis?** Different jobs. MongoDB is the source of truth: users, rooms, activities, every individual vote, history. Redis is the real-time engine: atomic counters, Pub/Sub between instances, presence, rate limits, sequence numbers, locks. If Redis loses everything, no vote is lost; if MongoDB is down, votes are refused rather than shown and lost.

**Why a monolith?** One deployable with clear internal layers (api → service → store/live, plus pure `tally` rules). Microservices would add network failure modes without a scaling benefit at this size; horizontal scaling already works because instances are stateless and coordinate through Redis.

## The vote pipeline (most likely deep dive)

1. Validate everything server-side: participant token (signed, bound to one room), activity status and timer, and the answer itself — canonicalised so equal answers compare equal.
2. One MongoDB transaction: upsert the vote (unique index on activity + participant) and insert a **tally event** with the exact counter delta. That's the transactional-outbox pattern.
3. Apply the delta in Redis with a Lua script: `SADD applied eventId` — if it was already there, stop; otherwise `HINCRBY` each field. Atomic, so applying twice is a no-op.
4. Mark the event applied; broadcast a debounced full results snapshot via Pub/Sub.

**“How do you prevent duplicate votes?”** Three layers: the client sends a request ID and reuses it on retry, so the server recognises the retry and returns the stored result; the unique index makes a second vote by the same participant impossible even under concurrency; and each counter update is guarded by its event ID so reprocessing can't double count. Tested with 200 concurrent participants each sending their request twice, and in the load test 1,000 retries were absorbed with zero extra votes.

**“Is it exactly-once?”** I don't claim distributed exactly-once delivery. Delivery is at-least-once (the reconciler retries), and processing is idempotent, so the *effect* is exactly once. The final result is always recomputed from MongoDB at close.

**“What if Redis goes down mid-vote?”** The transaction already committed, so the vote is safe and the participant sees “Counted”. The event stays pending; a reconciler retries every two seconds and the guard makes that safe. Snapshots fall back to counting from MongoDB. Tested: eight votes during an outage, reconciler run twice, counts exact.

**“What if Redis restarts and loses the counters?”** The Lua script sees the `_ready` marker is missing and the service rebuilds: it reads all votes *and* all event IDs from one MongoDB snapshot, swaps them into Redis atomically, then re-applies any event not in the snapshot. Without including the event IDs you could lose or double count votes that land during the rebuild. A watchdog also compares Redis and MongoDB every 30 seconds.

**“How do votes become live updates?”** After applying, the service schedules a results broadcast for that activity, coalescing bursts into one message per ~120 ms. It publishes to a Redis channel per room; every instance's hub subscribes with a pattern and forwards to its local sockets, filtered by role.

## Real-time questions

**“How do you handle reconnects and missed messages?”** Pub/Sub isn't durable, so every event carries a per-room sequence number from `INCR`. The first socket message is an authoritative snapshot. If a client sees a gap, it reloads the snapshot over REST. It reconnects with jittered exponential backoff and polls the snapshot while disconnected. If the hub's own Redis subscription reconnects, it tells every client to resync.

**“Race between snapshot and live events?”** The socket is registered before the snapshot is computed, so events can't fall in between; the client buffers early events and drops any whose sequence isn't newer than the snapshot's.

**“Slow clients?”** Each socket has a bounded buffer. If it fills, that socket is closed rather than slowing the room; the client reconnects and reloads.

**“How do you control what each viewer sees?”** The hub filters per role: hosts get everything; participants get full results only if the activity's visibility allows (otherwise just the count); presenter screens get stripped results when the host hides them; pending questions go to hosts only, with a `noop` to others so their sequence stays contiguous.

## Security questions

- Passwords: bcrypt cost 12, constant-time-ish login (dummy hash for unknown emails), generic error.
- Sessions: JWT in an httpOnly, Secure, SameSite=Lax cookie; the secret is required in production.
- CSRF: SameSite plus JSON-only bodies plus an Origin allow-list on writes. WebSocket upgrades check Origin too.
- Authorization: every host endpoint checks room ownership; participant tokens are room-bound; cross-room votes are refused (tested).
- Input: unknown JSON fields rejected, strict lengths, control characters stripped, profanity filter, body size limit.
- Abuse: Redis rate limits per IP (generous for shared NAT) and per participant.
- **Anonymous voting limitation** (be upfront): identity is per browser, so someone can clear storage and vote again. Mitigations: rate limits, optional required names, CSV review. True one-person-one-vote needs sign-in, which kills instant joining — it's a product trade-off.

## “The hardest problem” (for the video)

Pick one and tell it as a story:

1. **Correct counts under failure** — designing the outbox + idempotent apply + snapshot rebuild so that Redis can be wrong temporarily but never permanently.
2. **The load-test crash** — at 500 concurrent sockets the server panicked with “send on closed channel”: the hub copied a room's clients and delivered to one being torn down. Found it in the logs, reproduced it under the race detector, fixed it with a per-client lock and closed flag plus a recover around dispatch, then re-ran 500 and 1,000 participants clean.
3. **O(N²) fan-out** — 1,000 people joining meant ~155k messages; slow sockets were dropped and only 612 of 1,000 voted. Coalescing join announcements brought it to ~18k messages and 1,000/1,000 votes.

## Testing questions

25 Go tests (unit rules plus integration against real MongoDB/Redis, including concurrency, outage and data-loss scenarios), 12 frontend tests, Playwright end-to-end tests of the full host → audience → presenter flow with five phones, and k6 load tests at 200, 500 and 1,000 participants — every run ending with a check that Redis matches MongoDB.

## Frontend questions

- **State sync:** one hook (`useLiveRoom`) owns the socket, snapshot, sequence tracking, reconnection and fallback polling for all three experiences.
- **The intro:** a stable-fluids solver in WebGL2 (advection, vorticity confinement, 20 Jacobi pressure iterations, gradient subtraction). The dye field is a mask in the final shader: dense dye makes the welcome layer transparent so the real DOM page shows through; velocity refracts the text. Coverage is sampled from a 24×24 render target to decide when to finish. Skippable, keyboard-accessible, reduced-motion fallback.
- **Performance:** route-level code splitting, simulation capped at 2× DPR and low-resolution velocity, server-side coalescing so screens re-render a few times per second rather than per vote.

## Things you might be challenged on

- *“Why not Socket.IO / Firebase?”* The brief required Go, Gin, MongoDB and Redis; plain WebSockets with a small protocol (sequence numbers + snapshots) are simpler and fully under control.
- *“Why not SSE?”* Clients also send (reactions, heartbeats), and one bidirectional socket per screen is simpler to reason about.
- *“Why fixed-window rate limiting?”* Simple, one atomic Lua call, good enough for abuse protection; sliding windows would be smoother but aren't needed here.
- *“Why does the limiter fail open?”* Availability during a live session matters more than strict limits for a few seconds; it's logged.
- *“What would you add next?”* Multi-instance load test, OAuth for hosts, organisation workspaces, per-room data retention settings, and a quiz mode with scoring.
