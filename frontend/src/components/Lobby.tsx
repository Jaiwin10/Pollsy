import { useEffect, useState } from 'react'
import { api, errMsg, newRequestId } from '../lib/api'
import { useLiveRoom } from '../lib/live'
import { store, tokenKey } from '../lib/storage'
import type { Snapshot } from '../lib/types'
import { ResultsView } from './Results'
import { ConnBadge } from './ui'
import { colorFor } from '../lib/format'
import { useToast } from '../lib/toast'

/*
  The landing page's live demo is a real room (code POLLSY). Visitors join it
  anonymously and vote through exactly the same pipeline as any audience:
  MongoDB transaction, Redis counters, Pub/Sub, WebSockets. Nothing is faked.
*/
export default function Lobby({ code }: { code: string }) {
  const [token, setToken] = useState<string | null>(() => store.get(tokenKey(code)))
  const [failed, setFailed] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const toast = useToast()

  useEffect(() => {
    if (token) return
    api<{ token: string }>(`/join/${code}`, { body: { via: 'embed' } })
      .then((r) => { store.set(tokenKey(code), r.token); setToken(r.token) })
      .catch((e) => setFailed(errMsg(e)))
  }, [code, token])

  const [last, setLast] = useState<{ prompt: string; winner: string; pct: number; voters: number } | null>(null)
  useEffect(() => { api<{ yesterday: typeof last }>('/daily').then((r) => setLast(r.yesterday)).catch(() => undefined) }, [])

  const live = useLiveRoom({
    code, role: 'participant', token: token ?? undefined, enabled: !!token,
    fetchSnapshot: () => api<Snapshot>(`/live/${code}/state`, { token: token! }),
  })
  const { snap } = live
  useEffect(() => {
    if (live.gone) { store.del(tokenKey(code)); setToken(null) }
  }, [live.gone, code])

  if (failed) return <p className="faint">The live demo is resting right now ({failed}). Create a room to try the real thing.</p>
  if (!snap?.activity) return <div className="lobby-skel skeleton" />

  const a = snap.activity
  const mine = snap.myVote?.choices ?? []
  const vote = async (id: string) => {
    setBusy(id)
    try {
      const r = await api<{ payload: { choices: string[] } }>(`/live/activities/${a.id}/votes`, {
        token: token!, body: { payload: { choices: [id] }, requestId: newRequestId() },
      })
      live.setSnap((s) => (s ? { ...s, myVote: r.payload } : s))
    } catch (e) {
      toast(errMsg(e), 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="lobby dark">
      <div className="lobby-q">
        <div className="row between gap-12 wrap-row">
          <span className="eyebrow">{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
          <ConnBadge conn={live.conn} degraded={snap.degraded} />
        </div>
        <h3 className="h2 lobby-prompt">{a.prompt}</h3>
        <div className="lobby-opts" role="group" aria-label="Vote in the live demo">
          {(a.options ?? []).map((o, i) => (
            <button key={o.id} className={`lobby-opt ${mine.includes(o.id) ? 'on' : ''}`} style={{ ['--c' as any]: colorFor(i) }}
              aria-pressed={mine.includes(o.id)} disabled={busy !== null} onClick={() => vote(o.id)}>
              <span className="lobby-opt-dot" />{o.label}
            </button>
          ))}
        </div>
        <p className="faint lobby-note">
          {mine.length ? 'Counted. You can change your mind until tomorrow’s question.' : 'Tap one. Everyone on this page sees it straight away.'}
        </p>
        {last && <p className="lobby-last">Last time we asked “{last.prompt}” and <b>{last.winner}</b> won with {Math.round(last.pct)}% of {last.voters.toLocaleString()} {last.voters === 1 ? 'vote' : 'votes'}.</p>}
      </div>
      <div className="lobby-res">
        <ResultsView activity={a} results={snap.results} orientation="vertical" mine={mine} />
        <p className="mono faint lobby-count">{(snap.results?.voters ?? 0).toLocaleString()} {snap.results?.voters === 1 ? 'vote' : 'votes'} today, {snap.online} {snap.online === 1 ? 'person' : 'people'} here now</p>
      </div>
    </div>
  )
}
