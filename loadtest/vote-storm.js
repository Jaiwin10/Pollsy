// k6 load test: a room of N simultaneous participants.
//
//   k6 run -e BASE_URL=http://localhost:8080 -e VUS=200 loadtest/vote-storm.js
//
// Each virtual user is one audience member on their own phone:
//   1. joins the room by code (no account)
//   2. opens a WebSocket like the real client and waits for the snapshot
//   3. votes once, then immediately re-sends the SAME request (network retry)
//      and a DIFFERENT answer (activity forbids changes) -> both must not count
//   4. measures how long until a live "results" event arrives over the socket
//
// setup() creates a host account, room and live poll; teardown() asks the
// server whether the Redis live counters match MongoDB and prints stats.

import http from 'k6/http'
import ws from 'k6/ws'
import { check, sleep } from 'k6'
import { Counter, Trend, Rate } from 'k6/metrics'

const BASE = __ENV.BASE_URL || 'http://localhost:8080'
const WS_BASE = BASE.replace(/^http/, 'ws')
const VUS = Number(__ENV.VUS || 200)

export const options = {
  scenarios: {
    audience: { executor: 'per-vu-iterations', vus: VUS, iterations: 1, maxDuration: '3m' },
  },
  thresholds: {
    vote_accepted_ok: ['rate>0.99'],
    http_req_failed: ['rate<0.02'],
    vote_latency: ['p(95)<500'],
    ws_result_latency: ['p(95)<1500'],
  },
}

const accepted = new Counter('votes_accepted')
const duplicates = new Counter('duplicate_requests_absorbed')
const refused = new Counter('second_votes_refused')
const unexpected = new Counter('vote_unexpected_status')
const acceptedOk = new Rate('vote_accepted_ok')
const voteLatency = new Trend('vote_latency', true)
const wsLatency = new Trend('ws_result_latency', true)
const wsConnect = new Trend('ws_connect_latency', true)

const json = { headers: { 'Content-Type': 'application/json' } }
const rid = () => `k6-${__VU}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

export function setup() {
  const email = `load-${Date.now()}@example.com`
  const r = http.post(`${BASE}/api/auth/register`, JSON.stringify({ name: 'Load Host', email, password: 'load-test-pass-1' }), json)
  check(r, { 'host registered': (x) => x.status === 201 })
  const cookie = r.cookies.pollsy_session[0].value
  const auth = { headers: { 'Content-Type': 'application/json', Cookie: `pollsy_session=${cookie}` } }
  const room = http.post(`${BASE}/api/rooms`, JSON.stringify({ title: `Load test ${new Date().toISOString()}` }), auth).json('room')
  const act = http.post(`${BASE}/api/rooms/${room.id}/activities`, JSON.stringify({
    kind: 'choice', prompt: 'Load test: pick one',
    options: [{ label: 'Alpha' }, { label: 'Bravo' }, { label: 'Charlie' }, { label: 'Delta' }],
    settings: { anonymous: true, allowChange: false, results: 'live', timerSec: 0 },
  }), auth).json('activity')
  const l = http.post(`${BASE}/api/activities/${act.id}/control`, JSON.stringify({ action: 'launch' }), auth)
  check(l, { 'poll launched': (x) => x.status === 200 })
  const baseline = http.get(`${BASE}/api/stats`).json('votesAccepted')
  return { code: room.code, roomId: room.id, activityId: act.id, options: act.options.map((o) => o.id), cookie, baseline }
}

export default function (d) {
  // 1. join
  const j = http.post(`${BASE}/api/join/${d.code}`, JSON.stringify({ via: 'code' }), json)
  if (!check(j, { 'joined': (x) => x.status === 200 })) return
  const token = j.json('token')
  const bearer = { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } }
  const choice = d.options[(__VU - 1) % d.options.length]

  // 2-4. socket + vote
  const t0 = Date.now()
  const res = ws.connect(`${WS_BASE}/ws/${d.code}?role=participant&token=${token}`, { headers: { Origin: BASE } }, (socket) => {
    let votedAt = 0
    let gotResult = false
    socket.on('message', (raw) => {
      const m = JSON.parse(raw)
      if (m.t === 'hello') {
        wsConnect.add(Date.now() - t0)
        // Spread the storm over ~1s like a real room reacting to a launch.
        sleep(Math.random())
        const requestId = rid()
        const body = JSON.stringify({ payload: { choices: [choice] }, requestId })
        votedAt = Date.now()
        const v = http.post(`${BASE}/api/live/activities/${d.activityId}/votes`, body, bearer)
        voteLatency.add(Date.now() - votedAt)
        const ok = v.status === 201 && v.json('status') === 'accepted'
        acceptedOk.add(ok)
        if (ok) accepted.add(1); else unexpected.add(1)

        // Same request again (retry after a dropped response): absorbed.
        const again = http.post(`${BASE}/api/live/activities/${d.activityId}/votes`, body, bearer)
        if (again.status === 200 && again.json('status') === 'duplicate') duplicates.add(1); else unexpected.add(1)

        // A different answer: this poll forbids changes, so it's refused.
        const other = d.options[__VU % d.options.length]
        const change = http.post(`${BASE}/api/live/activities/${d.activityId}/votes`,
          JSON.stringify({ payload: { choices: [other] }, requestId: rid() }),
          { ...bearer, responseCallback: http.expectedStatuses(409) })
        if (change.status === 409) refused.add(1); else unexpected.add(1)
      }
      if (m.t === 'results' && votedAt && !gotResult) {
        gotResult = true
        wsLatency.add(Date.now() - votedAt)
      }
    })
    socket.setTimeout(() => socket.close(), 6000)
  })
  check(res, { 'socket upgraded': (r) => r && r.status === 101 })
}

export function teardown(d) {
  sleep(3) // let the reconciler run if anything was deferred
  const auth = { headers: { Cookie: `pollsy_session=${d.cookie}` } }
  const c = http.get(`${BASE}/api/activities/${d.activityId}/consistency`, auth).json()
  const stats = http.get(`${BASE}/api/stats`).json()
  console.log(`CONSISTENCY ${JSON.stringify(c)}`)
  console.log(`SERVER_STATS ${JSON.stringify(stats)}`)
  const acceptedThisRun = stats.votesAccepted - d.baseline
  console.log(`ACCEPTED_THIS_RUN ${acceptedThisRun} of ${VUS} participants`)
  check(c, {
    'redis matches mongo': (x) => x.match === true,
    'every accepted vote counted exactly once': (x) => x.mongoVoters === acceptedThisRun && x.redisVoters === acceptedThisRun,
    'no pending tally events': (x) => x.pendingEvents === 0,
    'every participant got to vote': (x) => x.mongoVoters === VUS,
  })
}
