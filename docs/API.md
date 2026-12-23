# API reference

Base path `/api`. JSON in, JSON out. Errors always look like:

```json
{ "error": { "code": "already_voted", "message": "You've already answered this one." } }
```

Unknown JSON fields are rejected (`400 bad_json`), bodies over 64 KB return `413`, non-JSON bodies `415`, cross-site state-changing requests `403 bad_origin`, rate limits `429` with `Retry-After`.

**Auth:** hosts use the `pollsy_session` httpOnly cookie set by register/login. Participants send `Authorization: Bearer <participant token>` returned by join. Presenter screens use `?k=<presenterKey>`.

## Health & meta

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | Liveness: `{status, uptimeS}` |
| GET | `/ready` | Readiness: MongoDB + Redis checks, pending tally events; 503 if MongoDB is down, `mode: degraded` if only Redis is |
| GET | `/meta` | `{ai, reactions[], demoCode, publicUrl}` |
| GET | `/stats` | Process counters: votes accepted/duplicate/rejected, events applied/deferred, rebuilds, reconciled, WebSocket clients/delivered/dropped |

## Auth

| Method | Path | Body | Result |
|---|---|---|---|
| POST | `/auth/register` | `{name, email, password}` | `201 {user}` + cookie. `409 email_taken`, `400 invalid_email / weak_password` |
| POST | `/auth/login` | `{email, password}` | `200 {user}` + cookie. `401 bad_credentials` |
| POST | `/auth/logout` | — | `204`, cookie cleared |
| GET | `/auth/me` | — | `{user}` or `401` |

## Public launch endpoints

| Method and path | Who | What |
|---|---|---|
| `POST /api/auth/guest` | anyone | Start a guest session (or return the current one) |
| `POST /api/quick` `{prompt, options[], multi?}` | anyone | Create and launch a one-question room |
| `GET /api/results/:code` | anyone | Public results; 404 unless the host shares them |
| `POST /api/auth/forgot` `{email}`, `POST /api/auth/reset` `{token, password}` | anyone | Password reset. `forgot` answers the same whether or not the account exists |
| `PATCH /api/account`, `POST /api/account/password`, `POST /api/account/delete` | host | Manage the account |
| `POST /api/rooms/:id/duplicate` | host | Copy a room without its answers |
| `POST /api/live/report` `{reason}` | participant | Flag the room |
| `GET /api/admin`, `POST /api/admin/rooms/:id` `{blocked}` | admin | Totals, reports and take-downs; 404 for everyone else |

Quiz activities use `kind: "quiz"` with `settings.correct` (option IDs) and `settings.explain`. Both are stripped from everything participants and screens receive until the question closes. Snapshots then include `leaderboard`.

## Rooms (host)

| Method | Path | Notes |
|---|---|---|
| GET | `/overview?tz=Area/City` | Dashboard totals, recent rooms, answers per day (18 weeks) |
| GET | `/rooms?q=&status=` | Search by title or code prefix; filter `draft/live/ended` |
| POST | `/rooms` | `{title?, settings?}` → `201 {room}` (includes `code`, `presenterKey`) |
| GET | `/rooms/:id` | Owner only |
| PATCH | `/rooms/:id` | `{title?, settings?}` |
| DELETE | `/rooms/:id` | Deletes everything in the room |
| POST | `/rooms/:id/status` | `{status: "live" \| "ended"}` — ending closes the running activity |
| POST | `/rooms/:id/presenter-key` | Rotate the presenter link |
| GET | `/rooms/:id/state` | Host snapshot (see Snapshot) |
| GET | `/rooms/:id/report` | Recap: per-activity results, participation, median response time, changes, pulse, questions, reactions, totals |
| GET | `/rooms/:id/pulse` | Live Pulse buckets |
| GET | `/rooms/:id/export/results.csv` | Results per activity/option |
| GET | `/rooms/:id/export/answers.csv` | Every answer (names only for non-anonymous activities) |
| POST | `/rooms/:id/insights` | AI recap from real results (needs AI enabled) |

## Activities (host)

| Method | Path | Notes |
|---|---|---|
| GET | `/rooms/:id/activities` | Ordered list |
| POST | `/rooms/:id/activities` | ActivityInput → `201 {activity}` |
| PUT | `/rooms/:id/activities/order` | `{ids: [...]}` (must contain every activity once) |
| PATCH | `/activities/:aid` | ActivityInput. Once answers exist, type/options/scale range are locked (`409 has_votes`) |
| DELETE | `/activities/:aid` | Not while live/paused |
| POST | `/activities/:aid/duplicate` | Copy as a new draft |
| POST | `/activities/:aid/control` | `{action}`: `launch` (closes the current one), `pause`, `resume`, `close`, `focus` (show without opening), `hide_results`, `show_results` |
| POST | `/activities/:aid/words` | `{word, hide}` — moderate the word cloud |
| GET | `/activities/:aid/consistency` | `{redisVoters, mongoVoters, match, pendingEvents}` |
| POST | `/questions/:qid/moderate` | `{action}`: `approve`, `answer`, `reopen`, `hide`, `spotlight`, `unspotlight` |
| POST | `/ai/draft` | `{topic, count?, tone?}` → `{suggestions:[ActivityInput + why]}` |
| POST | `/ai/improve` | ActivityInput → `{score, verdict, issues[], improved}` |

**ActivityInput**

```json
{
  "kind": "choice | multi | scale | rank | words",
  "prompt": "3–200 chars",
  "description": "optional, ≤400",
  "options": [{ "id": "optional", "label": "1–80 chars" }],
  "settings": {
    "anonymous": true, "allowChange": true,
    "results": "live | after_vote | on_close | never",
    "timerSec": 0,
    "maxPicks": 2, "scaleMin": 1, "scaleMax": 5, "minLabel": "", "maxLabel": "", "maxWords": 1
  }
}
```

## Audience

| Method | Path | Notes |
|---|---|---|
| GET | `/join/:code` | Room preview (title, status, whether names are required). Codes are case-insensitive; spaces/dashes ignored |
| POST | `/join/:code` | `{name?, via?, token?}` → `{token, participant, room, rejoined}`. Passing a previous token for this room keeps the same identity. `410 room_ended`, `400 name_required` |
| GET | `/live/:code/state` | Snapshot for a participant (Bearer) or presenter (`?k=`) |
| POST | `/live/activities/:aid/votes` | `{payload, requestId}` → `201 accepted`, `200 updated / unchanged / duplicate`; `409 already_voted / paused / closed / not_open`; `400 invalid` |
| POST | `/live/questions` | `{text}` (3–280) |
| POST | `/live/questions/:qid/upvote` | One per participant; not your own |
| POST | `/live/react` | `{e}` one of 🔥 👏 😂 🤯 💜 👀 (also available over the socket) |

**Payload by kind:** `choice`/`multi` → `{choices:[optionId]}`, `scale` → `{value}`, `rank` → `{ranking:[every optionId]}`, `words` → `{words:[...]}`.

## Snapshot

```json
{
  "role": "participant", "seq": 42, "online": 37, "degraded": false,
  "room": { "id": "…", "code": "7KQ4ZP", "title": "…", "status": "live", "settings": { … }, "activeActivityId": "…", "joined": 41 },
  "activity": { "id": "…", "kind": "choice", "prompt": "…", "options": [ … ], "settings": { … }, "status": "live", "deadline": "…", "serverNow": "…" },
  "results": { "voters": 30, "options": [{ "id": "…", "label": "…", "count": 18, "pct": 60 }] },
  "position": 2, "total": 5,
  "myVote": { "choices": ["…"] },
  "questions": [ … ], "myUpvotes": [ … ], "reactions": { "🔥": 12 }
}
```

`results` is `null` when the viewer may not see them yet; `scale` results carry `{min,max,average,buckets}`, `rank` options carry `points` and `firsts`, word clouds carry `words:[{word,count}]`.

## WebSocket

`GET /ws/:code?role=participant&token=…` · `?role=presenter&k=…` · `?role=host` (cookie). The `Origin` header must be an allowed origin.

Server → client messages: `{"t": type, "room": id, "seq": n, "ts": ms, "d": data}`

| `t` | `d` |
|---|---|
| `hello` | Snapshot (always first) |
| `room` | Public room (status, active activity, settings) |
| `activity` | Public activity (status, timer, visibility, screen-hidden) |
| `results` | `{activityId, status, visibility, screenHidden, results}` — stripped to `{voters}` for viewers who may not see the distribution |
| `activity.closed` | `{activityId}` (presenter burst) |
| `presence` | `{online}` |
| `joined` | `{joined}` |
| `reactions` | `{burst: {"🔥": 3}}` |
| `pulse` | Increment for the current 10 s bucket |
| `qa` / `qa.host` / `qa.removed` | Question upserts (host-only for pending/hidden) / removal |
| `activities.order` | `{ids}` |
| `room.deleted`, `resync`, `noop`, `pong`, `error` | Control messages |

Client → server: `{"t":"ping"}` (every 20 s, refreshes presence), `{"t":"react","e":"🔥"}`.

Clients must ignore events with `seq ≤` the last applied one and reload the snapshot when a gap appears.
