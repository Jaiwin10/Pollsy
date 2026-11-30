# MongoDB & Redis design

## MongoDB (source of truth)

MongoDB must run as a **replica set** (Atlas always does; locally use `cmd/rsinit`) because votes are written in multi-document transactions.

| Collection | Purpose | Key fields | Indexes |
|---|---|---|---|
| `users` | Hosts | `email`, `name`, `passwordHash` (bcrypt), `createdAt` | `email` **unique** |
| `rooms` | Live sessions | `hostId`, `title`, `code`, `status` (`draft`/`live`/`ended`), `activeActivityId`, `settings` {reactions, questions, moderateQuestions, requireName, accent}, `presenterKey`, `stats` {participants, votes, reactions, questions, peakOnline}, `startedAt`, `endedAt` | `code` **unique**; `{hostId, updatedAt:-1}` |
| `activities` | Questions in a room | `roomId`, `order`, `kind`, `prompt`, `options[{id,label}]`, `settings` {anonymous, allowChange, results, timerSec, maxPicks, scaleMin/Max, labels, maxWords}, `status` (`draft`/`live`/`paused`/`closed`), `deadline`, `remainingSec`, `screenHidden`, `hiddenWords`, `final` (results computed at close) | `{roomId, order}`; `{status, deadline}` (timer worker) |
| `participants` | Audience members (no account) | `roomId`, `name?`, `joinedAt`, `via` (link/code/qr/embed) | `{roomId, joinedAt}` |
| `votes` | One durable answer per person per activity | `activityId`, `roomId`, `participantId`, `name?` (only if not anonymous), `payload` {choices / value / ranking / words}, `requestId`, `rev`, timestamps | `{activityId, participantId}` **unique** — the duplicate-vote guarantee; `{roomId, createdAt}` |
| `tally_events` | Transactional outbox for live counters | `_id` (UUID), `activityId`, `roomId`, `delta` {field: ±n}, `pending`, `appliedAt` | partial index `{pending, createdAt}` where `pending: true` (reconciler); `{activityId, createdAt}` (rebuilds) |
| `questions` | Audience Q&A | `roomId`, `participantId`, `name?`, `text`, `status` (`pending`/`open`/`answered`/`hidden`), `upvotes`, `spotlight` | `{roomId, createdAt:-1}` |
| `question_upvotes` | One upvote per person per question | `questionId`, `participantId` | `{questionId, participantId}` **unique** |
| `pulse` | Engagement timeline (10 s buckets) | `roomId`, `t`, `votes`, `reactions`, `joins`, `questions` | `{roomId, t}` **unique** (upsert target) |

Design notes:
- Votes store the **normalised answer**, not counts, so results can always be recomputed and audited. Counts are derived.
- `rooms.stats` is a denormalised convenience for the dashboard (updated outside the vote transaction to avoid a hot-document write conflict); reports and exports always aggregate from `votes`.
- Deleting a room removes its activities, votes, events, questions, upvotes, participants and pulse in one transaction.

## Redis (real-time engine)

All keys are prefixed `pollsy:`.

| Key | Type | Purpose | TTL |
|---|---|---|---|
| `act:<id>:counts` | Hash | Live counters for an activity: `_ready`, `_n` (voters), `o:<option>`, `v:<value>`, `_sum`, `p:<option>` (rank points), `f:<option>` (first places), `w:<word>` | 48 h (rebuildable) |
| `act:<id>:applied` | Set | IDs of tally events already applied — the idempotency guard | 48 h |
| `act:<id>:rebuild` | String | Short lock while counters are rebuilt | 15 s |
| `room:<id>:seq` | String (INCR) | Per-room event sequence number for gap detection | 7 d |
| `room:<id>:events` | Pub/Sub channel | Room events fanned out to every API instance | — |
| `room:<id>:presence` | Sorted set | Participant → last-seen ms | 24 h |
| `room:<id>:conns` | Hash | Participant → open socket count | 24 h |
| `room:<id>:reactions` | Hash | Reaction totals by emoji | — |
| `rl:<scope>:<key>:<window>` | String (INCR) | Fixed-window rate limits (api/auth/join per IP; vote/react/ask/ai per participant or host) | window |

### Lua scripts

- **apply** — `HEXISTS _ready` → `SADD applied eventId` → `HINCRBY` each delta field → refresh TTLs. Returns 1 applied / 0 duplicate / −1 counters missing.
- **replace** — delete counts + applied set, write rebuilt counts and the snapshot's event IDs atomically.
- **disconnect** — decrement a participant's socket count and remove them from presence when it reaches zero.
- **limit** — `INCR` + `PEXPIRE` on first hit.
- **unlock** — delete the lock only if it still holds our token.

### Why Redis isn't decorative here

Remove Redis and Pollsy loses: atomic live counters, cross-instance broadcasting, presence, rate limiting, sequence numbers and rebuild locks. Remove MongoDB and it loses every durable record. Each store does the job it is best at.
