import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { AnimatePresence, motion, Reorder } from 'framer-motion'
import { AppShell } from '../components/Shell'
import { Confirm, Empty, Modal, QR, Spinner, StatusChip } from '../components/ui'
import { Answer } from './Participant'
import { api, ApiError, errMsg } from '../lib/api'
import { useToast } from '../lib/toast'
import { useAuth } from '../lib/auth'
import type { Activity, ActivityInput, HostRoom, Kind, Meta, Option, Suggestion, Visibility } from '../lib/types'
import { colorFor, embedCode, formatCode, joinUrl, KIND_BLURB, KIND_LABEL, plural, presentUrl, resultsUrl } from '../lib/format'
import { Icon } from '../components/icons'
import { newOptionId } from '../lib/templates'
import { ThinkingOrb } from 'thinking-orbs'
import { BorderBeam } from 'border-beam'

const KINDS: Kind[] = ['choice', 'quiz', 'multi', 'scale', 'rank', 'words']
const WITH_OPTIONS: Kind[] = ['choice', 'multi', 'rank', 'quiz']

function blank(kind: Kind): ActivityInput {
  const settings = { anonymous: true, allowChange: true, results: 'live' as Visibility, timerSec: 0 }
  switch (kind) {
    case 'scale': return { kind, prompt: '', options: [], settings: { ...settings, scaleMin: 1, scaleMax: 5, minLabel: '', maxLabel: '' } }
    case 'quiz': return { kind, prompt: '', options: [0, 1, 2, 3].map(() => ({ id: newOptionId(), label: '' })), settings: { ...settings, anonymous: false, allowChange: false, results: 'on_close', timerSec: 20, correct: [], explain: '' } }
    case 'words': return { kind, prompt: '', options: [], settings: { ...settings, maxWords: 1 } }
    case 'multi': return { kind, prompt: '', options: [{ id: '', label: '' }, { id: '', label: '' }, { id: '', label: '' }], settings: { ...settings, maxPicks: 2 } }
    default: return { kind, prompt: '', options: [{ id: '', label: '' }, { id: '', label: '' }, { id: '', label: '' }], settings }
  }
}

function toInput(a: Activity): ActivityInput {
  return { kind: a.kind, prompt: a.prompt, description: a.description ?? '', options: (a.options ?? []).map((o) => ({ ...o })), settings: { ...a.settings } }
}

/** Convert an editor draft into what the API expects (drop empty trailing options). */
function clean(d: ActivityInput): ActivityInput {
  const options = WITH_OPTIONS.includes(d.kind) ? d.options.filter((o) => o.label.trim()) : []
  return { ...d, options }
}

export default function Studio() {
  const { id = '' } = useParams()
  const toast = useToast()
  const nav = useNavigate()
  const [room, setRoom] = useState<HostRoom | null>(null)
  const [acts, setActs] = useState<Activity[] | null>(null)
  const [sel, setSel] = useState<string | null>(null) // activity id or 'new'
  const [draft, setDraft] = useState<ActivityInput | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [modal, setModal] = useState<null | 'share' | 'settings' | 'ai' | 'delete'>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [r, a] = await Promise.all([api<{ room: HostRoom }>(`/rooms/${id}`), api<{ activities: Activity[] }>(`/rooms/${id}/activities`)])
      setRoom(r.room)
      setActs(a.activities)
      return a.activities
    } catch (e) { setLoadErr(errMsg(e)); return [] }
  }, [id])

  useEffect(() => {
    load().then((list) => {
      if (list.length) { setSel(list[0].id); setDraft(toInput(list[0])) }
      else { setSel('new'); setDraft(blank('choice')) }
    })
    api<Meta>('/meta').then(setMeta).catch(() => undefined)
  }, [load])

  const current = acts?.find((a) => a.id === sel) ?? null
  const edit = (fn: (d: ActivityInput) => ActivityInput) => { setDraft((d) => (d ? fn(d) : d)); setDirty(true); setErr(null) }

  const save = useCallback(async (): Promise<boolean> => {
    if (!draft) return true
    setSaving(true)
    setErr(null)
    try {
      const body = clean(draft)
      if (sel === 'new') {
        const r = await api<{ activity: Activity }>(`/rooms/${id}/activities`, { body })
        setActs((l) => [...(l ?? []), r.activity])
        setSel(r.activity.id)
        setDraft(toInput(r.activity))
      } else {
        const r = await api<{ activity: Activity }>(`/activities/${sel}`, { method: 'PATCH', body })
        setActs((l) => l?.map((a) => (a.id === r.activity.id ? r.activity : a)) ?? null)
        setDraft(toInput(r.activity))
      }
      setDirty(false)
      return true
    } catch (e) {
      setErr(errMsg(e))
      return false
    } finally { setSaving(false) }
  }, [draft, sel, id, toast])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (dirty) void save() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [dirty, save])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const select = async (aid: string) => {
    if (aid === sel) return
    if (dirty && !(await save())) return
    const a = acts?.find((x) => x.id === aid)
    if (a) { setSel(aid); setDraft(toInput(a)); setDirty(false); setErr(null) }
  }
  const addNew = async (kind: Kind) => {
    if (dirty && !(await save())) return
    setSel('new'); setDraft(blank(kind)); setDirty(false); setErr(null)
  }
  const reorder = async (list: Activity[]) => {
    setActs(list)
    try { await api(`/rooms/${id}/activities/order`, { method: 'PUT', body: { ids: list.map((a) => a.id) } }) }
    catch (e) { toast(errMsg(e), 'error'); void load() }
  }
  const duplicate = async () => {
    if (!current) return
    try {
      const r = await api<{ activity: Activity }>(`/activities/${current.id}/duplicate`, { body: {} })
      setActs((l) => [...(l ?? []), r.activity]); setSel(r.activity.id); setDraft(toInput(r.activity)); setDirty(false)
      toast('Duplicated.', 'ok')
    } catch (e) { toast(errMsg(e), 'error') }
  }
  const remove = async () => {
    if (sel === 'new') { setModal(null); const f = acts?.[0]; if (f) { setSel(f.id); setDraft(toInput(f)) } else setDraft(blank('choice')); setDirty(false); return }
    try {
      await api(`/activities/${sel}`, { method: 'DELETE' })
      const rest = acts?.filter((a) => a.id !== sel) ?? []
      setActs(rest)
      if (rest[0]) { setSel(rest[0].id); setDraft(toInput(rest[0])) } else { setSel('new'); setDraft(blank('choice')) }
      setDirty(false)
      toast('Activity deleted.', 'ok')
    } catch (e) { toast(errMsg(e), 'error') }
    setModal(null)
  }
  const goLive = async () => {
    if (dirty && !(await save())) return
    nav(`/app/rooms/${id}/live`)
  }

  if (loadErr) return <AppShell><div className="wrap"><Empty title="Can't open this room." body={loadErr} art="room" action={<Link className="btn btn-lime" to="/app">Back to rooms</Link>} /></div></AppShell>
  if (!room || !acts || !draft) return <AppShell><div className="center-screen"><Spinner /></div></AppShell>

  return (
    <AppShell wide actions={
      <div className="row gap-8">
        <button className="btn btn-ghost btn-sm hide-sm" onClick={() => setModal('share')}>Share</button>
        <a className="btn btn-ghost btn-sm hide-sm" href={presentUrl(room.code, room.presenterKey)} target="_blank" rel="noreferrer">Present ↗</a>
        <button className="btn btn-lime btn-sm" onClick={goLive}>{room.status === 'live' ? 'Control center' : 'Go live'}</button>
      </div>
    }>
      <div className="wrap-wide studio">
        <div className="studio-head">
          <Link to="/app" className="faint back">← Rooms</Link>
          <div className="row gap-12 wrap-row">
            <TitleEdit room={room} onSaved={setRoom} />
            <StatusChip status={room.status === 'ended' ? 'ended' : room.status === 'live' ? 'live' : 'draft'} />
            <button className="chip mono code-chip" onClick={() => setModal('share')} title="Share this room">{formatCode(room.code)}</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setModal('settings')}>Room settings</button>
            {room.status !== 'draft' && <Link className="btn btn-ghost btn-sm" to={`/app/rooms/${id}/recap`}>Recap</Link>}
          </div>
        </div>

        <GuestNote />
        <div className="studio-grid">
          {/* run of show */}
          <aside className="runlist" aria-label="Run of show">
            <div className="row between"><span className="eyebrow">Run of show</span><span className="mono faint">{acts.length}</span></div>
            <Reorder.Group axis="y" values={acts} onReorder={(l) => void reorder(l)} className="run-items">
              {acts.map((a, i) => (
                <Reorder.Item key={a.id} value={a} className={`run-item ${sel === a.id ? 'on' : ''}`} whileDrag={{ scale: 1.03, boxShadow: '0 20px 40px rgba(0,0,0,.4)' }}>
                  <button className="run-btn" onClick={() => void select(a.id)}>
                    <span className="run-n mono">{String(i + 1).padStart(2, '0')}</span>
                    <span className="grow run-text"><span className="run-kind"><Icon name={a.kind} size={14} /> {KIND_LABEL[a.kind]}</span><span className="run-prompt">{a.prompt}</span></span>
                    {a.status !== 'draft' && <StatusChip status={a.status} />}
                  </button>
                </Reorder.Item>
              ))}
            </Reorder.Group>
            {sel === 'new' && <div className="run-item on ghost"><span className="run-n mono">{String(acts.length + 1).padStart(2, '0')}</span><span className="run-prompt">{draft.prompt || 'New activity'}</span></div>}
            <div className="add-grid">
              {KINDS.map((k) => <button key={k} className="add-kind" onClick={() => void addNew(k)} title={KIND_BLURB[k]}><Icon name={k} size={16} />{KIND_LABEL[k]}</button>)}
            </div>
            <button className="btn btn-ghost btn-sm btn-block ai-btn" onClick={() => setModal('ai')} disabled={!meta?.ai} title={meta?.ai ? 'Draft questions from a topic' : 'AI is not enabled on this deployment'}>
              <Icon name="spark" /> Draft with AI{!meta?.ai && <span className="faint"> (off)</span>}
            </button>
          </aside>

          {/* editor */}
          <section className="editor card" aria-label="Activity editor">
            <Editor draft={draft} edit={edit} locked={!!current && current.status !== 'draft'} aiOn={!!meta?.ai} onApply={(s) => { setDraft({ ...s, options: (s.options ?? []).map((o, i) => ({ id: draft.options[i]?.id ?? '', label: o.label })) }); setDirty(true) }} />
            {err && <p className="error-text" role="alert">{err}</p>}
            <div className="editor-foot">
              <div className="row gap-8">
                {sel !== 'new' && <button className="btn btn-ghost btn-sm" onClick={duplicate}>Duplicate</button>}
                <button className="btn btn-danger btn-sm" onClick={() => setModal('delete')}>{sel === 'new' ? 'Discard' : 'Delete'}</button>
              </div>
              <div className="row gap-12">
                <span className="faint mono save-state" aria-live="polite">{saving ? 'Saving…' : dirty ? 'Unsaved' : sel === 'new' ? 'Not saved yet' : 'All saved'}</span>
                <button className="btn btn-lime" onClick={() => void save()} disabled={saving || (!dirty && sel !== 'new')}>{sel === 'new' ? 'Add to room' : 'Save changes'} <span className="kbd hide-sm">⌘S</span></button>
              </div>
            </div>
          </section>

          {/* preview */}
          <aside className="preview" aria-label="Participant preview">
            <span className="eyebrow">Phone preview</span>
            <div className="phone">
              <div className="phone-notch" />
              <div className="phone-screen dark">
                <span className="mono faint" style={{ fontSize: 11 }}>{formatCode(room.code)} · {room.title}</span>
                <h3 className="phone-prompt">{draft.prompt || 'Your question appears here'}</h3>
                {draft.description && <p className="faint" style={{ fontSize: 13, margin: 0 }}>{draft.description}</p>}
                <PreviewAnswer draft={draft} />
              </div>
            </div>
            <p className="hint center">What your audience sees. Tap around, nothing is sent.</p>
          </aside>
        </div>
      </div>

      <ShareModal open={modal === 'share'} onClose={() => setModal(null)} room={room} onRoom={setRoom} />
      <SettingsModal open={modal === 'settings'} onClose={() => setModal(null)} room={room} onRoom={setRoom} />
      <AIDraftModal open={modal === 'ai'} onClose={() => setModal(null)} roomId={id} onAdded={(list) => { setActs((l) => [...(l ?? []), ...list]); if (list[0]) { setSel(list[0].id); setDraft(toInput(list[0])); setDirty(false) } }} />
      <Confirm open={modal === 'delete'} danger title={sel === 'new' ? 'Discard this draft?' : 'Delete this activity?'} confirm={sel === 'new' ? 'Discard' : 'Delete'}
        body={current && current.status !== 'draft' ? 'Its answers will be deleted too.' : 'This can’t be undone.'} onClose={() => setModal(null)} onConfirm={() => void remove()} />
    </AppShell>
  )
}

/** Guests can do everything; this just tells them how to keep it. */
export function GuestNote() {
  const { user } = useAuth()
  if (!user?.guest) return null
  return <p className="guest-note">You’re trying Pollsy as a guest, so this room is kept for 30 days. <Link className="link" to={`/signup?next=${encodeURIComponent(location.pathname)}`}>Create a free account</Link> to keep it.</p>
}

function PreviewAnswer({ draft }: { draft: ActivityInput }) {
  const toast = useToast()
  const a = useMemo<Activity>(() => ({
    id: 'preview', order: 0, kind: draft.kind, prompt: draft.prompt, status: 'live', screenHidden: false,
    options: clean(draft).options.map((o, i) => ({ id: o.id || `p${i}`, label: o.label })), settings: draft.settings,
  }), [draft])
  if (WITH_OPTIONS.includes(draft.kind) && (a.options?.length ?? 0) < 2) return <p className="faint" style={{ fontSize: 13 }}>Add at least two options to preview.</p>
  return <Answer key={JSON.stringify(a.options) + a.kind + (a.settings.maxWords ?? '')} a={a} busy={false} onSubmit={() => toast('Preview only — nothing was sent.')} />
}

/* ------------------------------------------------------------------ editor */

function Editor({ draft, edit, locked, aiOn, onApply }: { draft: ActivityInput; edit: (fn: (d: ActivityInput) => ActivityInput) => void; locked: boolean; aiOn: boolean; onApply: (s: Suggestion) => void }) {
  const [more, setMore] = useState(false)
  const [desc, setDesc] = useState(!!draft.description)
  const optRefs = useRef<(HTMLInputElement | null)[]>([])
  const s = draft.settings
  const set = (patch: Partial<ActivityInput['settings']>) => edit((d) => ({ ...d, settings: { ...d.settings, ...patch } }))
  const setOpt = (i: number, label: string) => edit((d) => ({ ...d, options: d.options.map((o, j) => (j === i ? { ...o, label } : o)) }))
  const addOpt = (focus = true) => {
    if (draft.options.length >= maxOpts) return
    edit((d) => ({ ...d, options: [...d.options, { id: d.kind === 'quiz' ? newOptionId() : '', label: '' }] }))
    if (focus) window.setTimeout(() => optRefs.current[draft.options.length]?.focus(), 30)
  }
  const moveOpt = (i: number, dir: number) => edit((d) => {
    const j = i + dir
    if (j < 0 || j >= d.options.length) return d
    const o = [...d.options];[o[i], o[j]] = [o[j], o[i]]
    return { ...d, options: o }
  })
  const delOpt = (i: number) => edit((d) => ({ ...d, options: d.options.filter((_, j) => j !== i), settings: { ...d.settings, correct: d.settings.correct?.filter((c) => c !== d.options[i].id) } }))
  const maxOpts = draft.kind === 'rank' ? 8 : draft.kind === 'quiz' ? 6 : 10
  const mark = (oid: string) => set({ correct: s.correct?.includes(oid) ? s.correct.filter((c) => c !== oid) : [...(s.correct ?? []), oid] })
  const switchKind = (k: Kind) => edit((d) => {
    const b = blank(k)
    const keep: Option[] = d.options.filter((o) => o.label.trim())
    return { ...b, prompt: d.prompt, description: d.description, options: WITH_OPTIONS.includes(k) ? (keep.length >= 2 ? keep.map((o) => ({ ...o, id: k === 'quiz' ? o.id || newOptionId() : o.id })) : b.options) : [], settings: k === 'quiz' || d.kind === 'quiz' ? b.settings : { ...b.settings, anonymous: d.settings.anonymous, results: d.settings.results, timerSec: d.settings.timerSec, allowChange: d.settings.allowChange } }
  })
  const hasOptions = WITH_OPTIONS.includes(draft.kind)

  return (
    <div className="stack gap-24">
      <div className="kind-tiles" role="radiogroup" aria-label="Activity type">
        {KINDS.map((k) => (
          <button key={k} role="radio" aria-checked={draft.kind === k} className={`kind-tile ${draft.kind === k ? 'on' : ''}`} disabled={locked && draft.kind !== k}
            onClick={() => switchKind(k)} title={KIND_BLURB[k]}>
            <span className="kind-ico"><Icon name={k} size={22} /></span><span>{KIND_LABEL[k]}</span>
          </button>
        ))}
      </div>
      {locked && <p className="hint">This activity has been run, so its type and options are locked once answers exist. Duplicate it to make a variation.</p>}

      <div className="field">
        <label htmlFor="prompt">Question</label>
        <textarea id="prompt" className="textarea prompt-input" rows={2} maxLength={200} value={draft.prompt}
          placeholder={draft.kind === 'words' ? 'e.g. One word for how this week felt' : draft.kind === 'scale' ? 'e.g. How confident do you feel about the launch?' : 'e.g. What should we tackle first?'}
          onChange={(e) => edit((d) => ({ ...d, prompt: e.target.value }))} />
        <div className="row between"><span className="hint">{KIND_BLURB[draft.kind]}</span><span className="hint mono">{draft.prompt.length}/200</span></div>
      </div>

      {desc ? (
        <div className="field">
          <label htmlFor="desc">Context (optional)</label>
          <input id="desc" className="input" maxLength={400} value={draft.description ?? ''} placeholder="A short line of context under the question"
            onChange={(e) => edit((d) => ({ ...d, description: e.target.value }))} />
        </div>
      ) : <button className="linklike faint add-desc" onClick={() => setDesc(true)}>+ Add context line</button>}

      {hasOptions && (
        <div className="field">
          <span className="label">Answers {draft.kind === 'rank' ? '(people will order these)' : draft.kind === 'quiz' ? '(tick the right one)' : ''}</span>
          <AnimatePresence initial={false}>
            {draft.options.map((o, i) => (
              <motion.div key={i} className="opt-edit" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
                {draft.kind === 'quiz'
                  ? <button type="button" className={`opt-right ${s.correct?.includes(o.id) ? 'on' : ''}`} aria-pressed={!!s.correct?.includes(o.id)} aria-label={`Option ${i + 1} is a right answer`} onClick={() => mark(o.id)}><Icon name="check" size={16} /></button>
                  : <span className="opt-dot" style={{ background: colorFor(i) }} aria-hidden="true" />}
                <input ref={(el) => { optRefs.current[i] = el }} className="input" value={o.label} maxLength={80} placeholder={`Option ${String.fromCharCode(65 + i)}`}
                  aria-label={`Option ${i + 1}`} disabled={locked && draft.kind !== 'quiz' && !!o.id}
                  onChange={(e) => setOpt(i, e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (i === draft.options.length - 1) addOpt(); else optRefs.current[i + 1]?.focus() } }} />
                {!locked && (
                  <span className="row gap-4 opt-tools">
                    <button className="btn btn-ghost btn-icon btn-sm" aria-label="Move up" disabled={i === 0} onClick={() => moveOpt(i, -1)}>↑</button>
                    <button className="btn btn-ghost btn-icon btn-sm" aria-label="Move down" disabled={i === draft.options.length - 1} onClick={() => moveOpt(i, 1)}>↓</button>
                    <button className="btn btn-ghost btn-icon btn-sm" aria-label="Remove option" disabled={draft.options.length <= 2} onClick={() => delOpt(i)}>✕</button>
                  </span>
                )}
              </motion.div>
            ))}
          </AnimatePresence>
          {!locked && draft.options.length < maxOpts && <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => addOpt()}>+ Add option</button>}
        </div>
      )}

      {draft.kind === 'quiz' && (
        <div className="field"><label htmlFor="explain">Why it’s right (optional)</label>
          <input id="explain" className="input" maxLength={240} value={s.explain ?? ''} onChange={(e) => set({ explain: e.target.value })} />
          <span className="hint">Shown with the answer once voting closes.</span></div>
      )}

      {draft.kind === 'multi' && (
        <Setting label="Max picks" hint="How many answers each person may choose.">
          <Stepper value={s.maxPicks ?? 2} min={1} max={Math.max(1, draft.options.filter((o) => o.label.trim()).length)} onChange={(v) => set({ maxPicks: v })} />
        </Setting>
      )}
      {draft.kind === 'scale' && (
        <div className="grid-2">
          <Setting label="Range" hint={locked ? 'Locked once people answer.' : 'From – to.'}>
            <div className="row gap-8">
              <select className="select" value={s.scaleMin ?? 1} disabled={locked} onChange={(e) => set({ scaleMin: +e.target.value })} aria-label="Scale minimum">{[0, 1].map((v) => <option key={v}>{v}</option>)}</select>
              <span>to</span>
              <select className="select" value={s.scaleMax ?? 5} disabled={locked} onChange={(e) => set({ scaleMax: +e.target.value })} aria-label="Scale maximum">{[3, 4, 5, 7, 10].map((v) => <option key={v}>{v}</option>)}</select>
            </div>
          </Setting>
          <Setting label="End labels" hint="Optional words under each end.">
            <div className="row gap-8">
              <input className="input" placeholder="Low" maxLength={40} value={s.minLabel ?? ''} onChange={(e) => set({ minLabel: e.target.value })} aria-label="Low label" />
              <input className="input" placeholder="High" maxLength={40} value={s.maxLabel ?? ''} onChange={(e) => set({ maxLabel: e.target.value })} aria-label="High label" />
            </div>
          </Setting>
        </div>
      )}
      {draft.kind === 'words' && (
        <Setting label="Entries per person" hint="Each entry can be a word or a short phrase.">
          <div className="seg">{[1, 2, 3].map((n) => <button key={n} aria-pressed={(s.maxWords ?? 1) === n} onClick={() => set({ maxWords: n })}>{n}</button>)}</div>
        </Setting>
      )}

      <Setting label="Timer" hint={draft.kind === 'quiz' ? 'Right answers earn up to 1,000 points. Quicker is worth more.' : 'Voting closes itself when it hits zero.'}>
        <div className="seg">{[[0, 'Off'], ...(draft.kind === 'quiz' ? [[10, '10s'], [20, '20s'], [30, '30s'], [60, '1m']] : [[15, '15s'], [30, '30s'], [60, '1m'], [120, '2m'], [300, '5m']])].map(([v, l]) => <button key={v} aria-pressed={s.timerSec === v} onClick={() => set({ timerSec: v as number })}>{l}</button>)}</div>
      </Setting>

      {draft.kind !== 'quiz' && <button className="disclose" aria-expanded={more} onClick={() => setMore((m) => !m)}>
        <span>{more ? '−' : '+'}</span> Privacy & results {!more && <span className="faint">· {s.anonymous ? 'anonymous' : 'named'}, results {visLabel(s.results)}</span>}
      </button>}
      <AnimatePresence initial={false}>
        {more && draft.kind !== 'quiz' && (
          <motion.div className="stack gap-24" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            <Setting label="Who sees results" hint="Hosts always see everything. You can also hide results on the big screen live.">
              <div className="seg">
                {(['live', 'after_vote', 'on_close', 'never'] as Visibility[]).map((v) => <button key={v} aria-pressed={s.results === v} onClick={() => set({ results: v })}>{visLabel(v, true)}</button>)}
              </div>
            </Setting>
            <label className="switch"><input type="checkbox" checked={s.anonymous} onChange={(e) => set({ anonymous: e.target.checked })} /><span className="track" />
              <span><b>Anonymous</b><br /><span className="hint">{s.anonymous ? 'Answers are never linked to names.' : 'Names (if people gave one) appear in your CSV export.'}</span></span></label>
            <label className="switch"><input type="checkbox" checked={s.allowChange} onChange={(e) => set({ allowChange: e.target.checked })} /><span className="track" />
              <span><b>Let people change their answer</b><br /><span className="hint">{s.allowChange ? 'Changes move their vote; they never add a second one.' : 'First answer is final.'}</span></span></label>
          </motion.div>
        )}
      </AnimatePresence>

      <Critique draft={draft} aiOn={aiOn} onApply={onApply} />
    </div>
  )
}

const visLabel = (v: Visibility, short = false) => ({ live: short ? 'Live' : 'live', after_vote: short ? 'After voting' : 'after voting', on_close: short ? 'When closed' : 'when closed', never: short ? 'Screen only' : 'on screen only' }[v])

function Setting({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="setting"><div><span className="label">{label}</span>{hint && <p className="hint" style={{ margin: '2px 0 0' }}>{hint}</p>}</div>{children}</div>
}

function Stepper({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="stepper">
      <button className="btn btn-ghost btn-icon btn-sm" aria-label="Fewer" disabled={value <= min} onClick={() => onChange(value - 1)}>−</button>
      <span className="num">{Math.min(value, max)}</span>
      <button className="btn btn-ghost btn-icon btn-sm" aria-label="More" disabled={value >= max} onClick={() => onChange(value + 1)}>+</button>
    </div>
  )
}

/* ------------------------------------------------------------------ AI critique */

interface CritiqueRes { score: number; verdict: string; issues: { type: string; note: string }[]; improved: Suggestion }

function Critique({ draft, aiOn, onApply }: { draft: ActivityInput; aiOn: boolean; onApply: (s: Suggestion) => void }) {
  const [res, setRes] = useState<CritiqueRes | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  useEffect(() => { setRes(null) }, [draft.kind])
  if (!aiOn) return null
  const run = async () => {
    setBusy(true)
    try { setRes(await api<CritiqueRes>('/ai/improve', { body: clean(draft) })) } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <div className="critique">
      <div className="row between gap-12 wrap-row">
        <span><b className="row gap-8"><Icon name="spark" /> Wording check</b> <span className="faint">Catches leading, unclear or overlapping questions.</span></span>
        <button className="btn btn-ghost btn-sm" onClick={run} disabled={busy || draft.prompt.trim().length < 3}>{busy ? <><ThinkingOrb state="searching" size={20} theme="light" /> Reading…</> : res ? 'Check again' : 'Check my question'}</button>
      </div>
      {res && (
        <motion.div className="stack gap-12" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
          <div className="row gap-12"><span className="num crit-score" style={{ color: res.score >= 8 ? '#2c7a16' : res.score >= 5 ? '#96620a' : '#c23614' }}>{res.score}/10</span><span>{res.verdict}</span></div>
          {res.issues.length > 0 && <ul className="crit-issues">{res.issues.map((x, i) => <li key={i}><span className="chip">{x.type.replace(/_/g, ' ')}</span> {x.note}</li>)}</ul>}
          <div className="crit-suggest">
            <span className="eyebrow">Suggested</span>
            <p style={{ margin: '4px 0' }}><b>{res.improved.prompt}</b></p>
            {res.improved.options?.length ? <p className="faint" style={{ margin: 0 }}>{res.improved.options.map((o) => o.label).join(' · ')}</p> : null}
            <button className="btn btn-lime btn-sm" style={{ marginTop: 10 }} onClick={() => { onApply(res.improved); setRes(null) }}>Use this version</button>
          </div>
        </motion.div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ modals */

function TitleEdit({ room, onSaved }: { room: HostRoom; onSaved: (r: HostRoom) => void }) {
  const [v, setV] = useState(room.title)
  const toast = useToast()
  useEffect(() => setV(room.title), [room.title])
  const commit = async () => {
    if (v.trim() === room.title) return
    try { const r = await api<{ room: HostRoom }>(`/rooms/${room.id}`, { method: 'PATCH', body: { title: v } }); onSaved(r.room) }
    catch (e) { toast(errMsg(e), 'error'); setV(room.title) }
  }
  return <input className="title-edit" value={v} maxLength={90} aria-label="Room name" onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
}

export function ShareModal({ open, onClose, room, onRoom }: { open: boolean; onClose: () => void; room: HostRoom; onRoom: (r: HostRoom) => void }) {
  const toast = useToast()
  const copy = (t: string, what: string) => { void navigator.clipboard?.writeText(t); toast(`${what} copied.`, 'ok') }
  const rotate = async () => {
    try { const r = await api<{ room: HostRoom }>(`/rooms/${room.id}/presenter-key`, { body: {} }); onRoom(r.room); toast('New screen link made. Old ones stop working.', 'ok') }
    catch (e) { toast(errMsg(e), 'error') }
  }
  const makePublic = async () => {
    try {
      const r = await api<{ room: HostRoom }>(`/rooms/${room.id}`, { method: 'PATCH', body: { settings: { ...room.settings, publicResults: true } } })
      onRoom(r.room); void navigator.clipboard?.writeText(resultsUrl(room.code)); toast('Results are public. Link copied.', 'ok')
    } catch (e) { toast(errMsg(e), 'error') }
  }
  return (
    <Modal open={open} onClose={onClose} title="Bring people in">
      <div className="share">
        <QR text={`${joinUrl(room.code)}?via=qr`} size={200} />
        <div className="stack gap-12 grow">
          <div><span className="eyebrow">Room code</span><p className="num share-code">{formatCode(room.code)}</p></div>
          <button className="btn btn-lime btn-sm" onClick={() => copy(joinUrl(room.code), 'Join link')}>Copy join link</button>
          <button className="btn btn-ghost btn-sm" onClick={() => copy(`Join "${room.title}" on Pollsy: ${joinUrl(room.code)} (code ${formatCode(room.code)})`, 'Invite')}>Copy invite text</button>
        </div>
      </div>
      <hr className="divider" style={{ margin: '20px 0' }} />
      <h3 className="share-h">On your website</h3>
      <p className="hint">Paste this where you want the poll to appear.</p>
      <div className="row gap-8 wrap-row">
        <button className="btn btn-ghost btn-sm" onClick={() => copy(embedCode(room.code), 'Embed code')}><Icon name="copy" size={15} /> Copy embed code</button>
        {room.settings.publicResults
          ? <button className="btn btn-ghost btn-sm" onClick={() => copy(resultsUrl(room.code), 'Results link')}>Copy results link</button>
          : <button className="btn btn-ghost btn-sm" onClick={makePublic}>Share results publicly</button>}
      </div>
      <hr className="divider" style={{ margin: '20px 0' }} />
      <h3 className="share-h">Presenter screen</h3>
      <p className="hint">A read-only big-screen view. Open it on the projector laptop. No login needed there.</p>
      <div className="row gap-8 wrap-row">
        <a className="btn btn-ghost btn-sm" href={presentUrl(room.code, room.presenterKey)} target="_blank" rel="noreferrer">Open screen ↗</a>
        <button className="btn btn-ghost btn-sm" onClick={() => copy(presentUrl(room.code, room.presenterKey), 'Screen link')}>Copy screen link</button>
        <button className="btn btn-ghost btn-sm" onClick={rotate}>Reset link</button>
      </div>
    </Modal>
  )
}

function SettingsModal({ open, onClose, room, onRoom }: { open: boolean; onClose: () => void; room: HostRoom; onRoom: (r: HostRoom) => void }) {
  const [s, setS] = useState(room.settings)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  useEffect(() => { if (open) setS(room.settings) }, [open, room.settings])
  const save = async () => {
    setBusy(true)
    try { const r = await api<{ room: HostRoom }>(`/rooms/${room.id}`, { method: 'PATCH', body: { settings: s } }); onRoom(r.room); toast('Room settings saved.', 'ok'); onClose() }
    catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const sw = (k: keyof typeof s, title: string, hint: string) => (
    <label className="switch"><input type="checkbox" checked={!!s[k]} onChange={(e) => setS({ ...s, [k]: e.target.checked })} /><span className="track" />
      <span><b>{title}</b><br /><span className="hint">{hint}</span></span></label>
  )
  return (
    <Modal open={open} onClose={onClose} title="Room settings">
      <div className="stack gap-16">
        {sw('reactions', 'Live reactions', 'Six emoji people can send any time; they float up the big screen.')}
        {sw('questions', 'Audience Q&A', 'People can post questions and upvote each other’s.')}
        {s.questions && sw('moderateQuestions', 'Approve questions first', 'New questions wait for you before anyone else sees them.')}
        {sw('publicResults', 'Share results publicly', 'Anyone with the results link can see totals. Never names or individual answers.')}
        {sw('requireName', 'Ask for names on entry', 'Otherwise people join anonymously and can add a name later.')}
        <div className="field"><span className="label">Accent colour</span>
          <div className="row gap-8">{['lime', 'coral', 'lavender', 'cobalt', 'butter', 'pink'].map((c) => (
            <button key={c} className={`swatch ${s.accent === c ? 'on' : ''}`} style={{ background: `var(--${c})` }} aria-label={c} aria-pressed={s.accent === c} onClick={() => setS({ ...s, accent: c })} />
          ))}</div>
        </div>
        <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-lime" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </Modal>
  )
}

function AIDraftModal({ open, onClose, roomId, onAdded }: { open: boolean; onClose: () => void; roomId: string; onAdded: (a: Activity[]) => void }) {
  const [topic, setTopic] = useState('')
  const [count, setCount] = useState(4)
  const [tone, setTone] = useState('neutral')
  const [mode, setMode] = useState<'poll' | 'quiz'>('poll')
  const [list, setList] = useState<(Suggestion & { on: boolean })[] | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const gen = async () => {
    setBusy(true)
    try {
      const r = await api<{ suggestions: Suggestion[] }>('/ai/draft', { body: { topic, count, tone, mode } })
      setList(r.suggestions.map((s) => ({ ...s, on: true })))
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  const add = async () => {
    setBusy(true)
    const added: Activity[] = []
    try {
      for (const s of list!.filter((x) => x.on)) {
        const { why: _why, on: _on, ...input } = s
        const r = await api<{ activity: Activity }>(`/rooms/${roomId}/activities`, { body: input })
        added.push(r.activity)
      }
      toast(`Added ${added.length} ${added.length === 1 ? 'activity' : 'activities'}. Edit anything you like.`, 'ok')
      onAdded(added); setList(null); setTopic(''); onClose()
    } catch (e) { toast(e instanceof ApiError ? e.message : errMsg(e), 'error'); if (added.length) onAdded(added) } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title="Draft with AI">
      {!list ? (
        <BorderBeam active={busy} theme="light" size="md" duration={3}><div className="stack gap-16 ai-form">
          <div className="field"><label htmlFor="topic">What’s it about?</label>
            <textarea id="topic" className="textarea" rows={4} maxLength={4000} value={topic} onChange={(e) => setTopic(e.target.value)}
              placeholder="Paste your agenda, notes or a paragraph from your slides" /></div>
          <div className="row gap-16 wrap-row">
            <div className="field"><span className="label">Make a</span><div className="seg">{(['poll', 'quiz'] as const).map((t) => <button key={t} type="button" aria-pressed={mode === t} onClick={() => setMode(t)}>{t}</button>)}</div></div>
            <div className="field"><span className="label">How many</span><Stepper value={count} min={1} max={8} onChange={setCount} /></div>
            <div className="field"><span className="label">Tone</span><div className="seg">{['playful', 'neutral', 'academic'].map((t) => <button key={t} aria-pressed={tone === t} onClick={() => setTone(t)}>{t}</button>)}</div></div>
          </div>
          <p className="hint">{mode === 'quiz' ? 'AI can get facts wrong. Check every answer before you use it.' : 'Nothing is added until you pick it, and you can edit everything.'}</p>
          <button className="btn btn-lime" onClick={gen} disabled={busy || topic.trim().length < 3}>{busy ? <><ThinkingOrb state="composing" size={20} theme="light" /> Writing your questions…</> : 'Suggest questions'}</button>
        </div></BorderBeam>
      ) : (
        <div className="stack gap-12">
          {list.map((s, i) => (
            <label key={i} className={`sugg ${s.on ? 'on' : ''}`}>
              <input type="checkbox" checked={s.on} onChange={(e) => setList((l) => l!.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} />
              <span className="grow">
                <span className="chip">{KIND_LABEL[s.kind]}</span>
                <b style={{ display: 'block', margin: '6px 0 2px' }}>{s.prompt}</b>
                {s.options?.length ? <span className="faint" style={{ fontSize: 13 }}>{s.options.map((o) => (s.settings.correct?.includes(o.id) ? `${o.label} (right)` : o.label)).join(' · ')}</span> : null}
                <span className="hint" style={{ display: 'block', marginTop: 4 }}>{s.why}</span>
              </span>
            </label>
          ))}
          <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-ghost" onClick={() => setList(null)}>Back</button>
            <button className="btn btn-lime" onClick={add} disabled={busy || !list.some((x) => x.on)}>{busy ? 'Adding…' : `Add ${plural(list.filter((x) => x.on).length, 'question')}`}</button>
          </div>
        </div>
      )}
    </Modal>
  )
}
