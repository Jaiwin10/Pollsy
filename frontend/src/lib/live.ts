import { useCallback, useEffect, useRef, useState } from 'react'
import type { Activity, Question, Results, RoomPublic, Snapshot } from './types'

/*
  useLiveRoom keeps one screen in sync with a room.

  - Opens a WebSocket; the first message ("hello") is an authoritative snapshot.
  - Every later event carries a per-room sequence number. Events that arrive
    before the snapshot are buffered; anything not newer than the snapshot is
    ignored; a gap in the sequence triggers a snapshot reload over REST.
  - Reconnects with jittered exponential backoff, and polls the REST snapshot
    while the socket is down, so a screen is never stuck showing stale data.
*/

export type ConnState = 'connecting' | 'live' | 'reconnecting' | 'offline'

export interface LiveEvent { t: string; seq: number; d: any }

interface Opts {
  code: string
  role: 'host' | 'participant' | 'presenter'
  token?: string
  presenterKey?: string
  enabled?: boolean
  fetchSnapshot: () => Promise<Snapshot>
  onEvent?: (e: LiveEvent) => void
}

export function useLiveRoom(o: Opts) {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [conn, setConn] = useState<ConnState>('connecting')
  const [gone, setGone] = useState<string | null>(null)
  const ref = useRef({ seq: -1, ready: false, queue: [] as LiveEvent[], ws: null as WebSocket | null, attempt: 0 })
  const optsRef = useRef(o)
  optsRef.current = o
  const snapRef = useRef<Snapshot | null>(null)
  snapRef.current = snap

  const resync = useCallback(async () => {
    try {
      const s = await optsRef.current.fetchSnapshot()
      ref.current.seq = Math.max(ref.current.seq, s.seq)
      setSnap(s)
    } catch (e: any) {
      if (e?.status === 404 || e?.status === 410 || e?.status === 401 || e?.status === 403) setGone(e.message)
    }
  }, [])

  const apply = useCallback((e: LiveEvent) => {
    const st = ref.current
    if (e.t === 'pong') return
    if (e.t === 'resync') { void resync(); return }
    if (e.seq > 0) {
      if (e.seq <= st.seq) return
      const gap = st.seq >= 0 && e.seq > st.seq + 1
      st.seq = e.seq
      if (gap) { void resync(); }
    }
    optsRef.current.onEvent?.(e)
    // Scores are computed when a quiz question (or the session) ends. Phones ask
    // at slightly different moments so a full room doesn't arrive all at once.
    const s = snapRef.current
    if ((e.t === 'activity.closed' && s?.activity?.kind === 'quiz') || (e.t === 'room' && e.d.status === 'ended' && s?.room.status !== 'ended')) {
      window.setTimeout(() => void resync(), optsRef.current.role === 'participant' ? 150 + Math.random() * 900 : 150)
    }
    if (e.t === 'room.deleted') { setGone('This room was deleted by its host.'); return }
    setSnap((s) => (s ? reduce(s, e, resync) : s))
  }, [resync])

  const enabled = o.enabled !== false
  useEffect(() => {
    if (!enabled) return
    let stopped = false
    let pollTimer: number | undefined
    let pingTimer: number | undefined
    let retryTimer: number | undefined

    const connect = () => {
      if (stopped) return
      const st = ref.current
      st.ready = false
      st.queue = []
      const q = new URLSearchParams({ role: optsRef.current.role })
      if (optsRef.current.token) q.set('token', optsRef.current.token)
      if (optsRef.current.presenterKey) q.set('k', optsRef.current.presenterKey)
      const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/${optsRef.current.code}?${q}`
      const ws = new WebSocket(url)
      st.ws = ws
      setConn(st.attempt === 0 ? 'connecting' : 'reconnecting')

      ws.onmessage = (m) => {
        let e: LiveEvent
        try { e = JSON.parse(m.data) } catch { return }
        if (e.t === 'hello') {
          const s = e.d as Snapshot
          st.seq = s.seq
          st.ready = true
          st.attempt = 0
          setSnap(s)
          setConn('live')
          window.clearInterval(pollTimer)
          pollTimer = undefined
          const queued = st.queue
          st.queue = []
          queued.forEach(apply)
          return
        }
        if (!st.ready) { st.queue.push(e); return }
        apply(e)
      }
      ws.onclose = (ev) => {
        if (st.ws !== ws || stopped) return
        st.ws = null
        if (ev.code === 1008 || ev.code === 4403) { setConn('offline'); return }
        setConn('reconnecting')
        // While the socket is down, keep the screen honest via REST.
        if (!pollTimer) pollTimer = window.setInterval(() => void resync(), 5000)
        const delay = Math.min(8000, 500 * 2 ** st.attempt) * (0.7 + Math.random() * 0.6)
        st.attempt++
        if (st.attempt > 3) void resync()
        retryTimer = window.setTimeout(connect, delay)
      }
      ws.onerror = () => ws.close()
    }

    connect()
    pingTimer = window.setInterval(() => {
      const ws = ref.current.ws
      if (ws?.readyState === WebSocket.OPEN) ws.send('{"t":"ping"}')
    }, 20000)
    const onVis = () => {
      if (document.visibilityState === 'visible' && !ref.current.ws) {
        window.clearTimeout(retryTimer)
        ref.current.attempt = 0
        connect()
      }
    }
    const onOnline = () => onVis()
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('online', onOnline)
    return () => {
      stopped = true
      window.clearInterval(pollTimer)
      window.clearInterval(pingTimer)
      window.clearTimeout(retryTimer)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('online', onOnline)
      const ws = ref.current.ws
      ref.current.ws = null
      ws?.close()
    }
  }, [enabled, o.code, o.role, o.token, o.presenterKey, apply, resync])

  const send = useCallback((msg: object) => {
    const ws = ref.current.ws
    if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(msg)); return true }
    return false
  }, [])

  return { snap, setSnap, conn, send, resync, gone }
}

function upsertQuestion(list: Question[], q: Question): Question[] {
  const i = list.findIndex((x) => x.id === q.id)
  const next = i >= 0 ? list.map((x) => (x.id === q.id ? q : x)) : [...list, q]
  return next
}

function reduce(s: Snapshot, e: LiveEvent, resync: () => void): Snapshot {
  switch (e.t) {
    case 'room': {
      const room = e.d as RoomPublic
      if (room.activeActivityId !== s.room.activeActivityId) {
        queueMicrotask(resync) // new activity: fetch it with its results in one go
      }
      return { ...s, room: { ...room, joined: Math.max(room.joined, s.room.joined) } }
    }
    case 'activity': {
      const a = e.d as Activity
      if (s.activity && a.id === s.activity.id) return { ...s, activity: a }
      if (a.id === s.room.activeActivityId) { queueMicrotask(resync); return s }
      return s
    }
    case 'results': {
      if (!s.activity || e.d.activityId !== s.activity.id) return s
      return { ...s, results: (e.d.results as Results) ?? s.results }
    }
    case 'presence':
      return { ...s, online: e.d.online }
    case 'joined':
      return { ...s, room: { ...s.room, joined: Math.max(s.room.joined, e.d.joined) } }
    case 'qa':
    case 'qa.host':
      return { ...s, questions: upsertQuestion(s.questions, e.d as Question) }
    case 'qa.removed':
      return s.role === 'host' ? s : { ...s, questions: s.questions.filter((q) => q.id !== e.d.id) }
    case 'reactions': {
      const r = { ...s.reactions }
      for (const [k, v] of Object.entries(e.d.burst as Record<string, number>)) r[k] = (r[k] ?? 0) + v
      return { ...s, reactions: r }
    }
  }
  return s
}

/** Countdown helper that corrects for client clock skew using serverNow. */
export function useCountdown(a: Activity | null | undefined) {
  const [left, setLeft] = useState<number | null>(null)
  useEffect(() => {
    if (!a) { setLeft(null); return }
    if (a.status === 'paused' && a.remainingSec) { setLeft(a.remainingSec); return }
    if (a.status !== 'live' || !a.deadline) { setLeft(null); return }
    const skew = a.serverNow ? new Date(a.serverNow).getTime() - Date.now() : 0
    const end = new Date(a.deadline).getTime()
    const tick = () => setLeft(Math.max(0, Math.ceil((end - (Date.now() + skew)) / 1000)))
    tick()
    const t = window.setInterval(tick, 250)
    return () => window.clearInterval(t)
  }, [a?.id, a?.status, a?.deadline, a?.remainingSec, a?.serverNow])
  return left
}
