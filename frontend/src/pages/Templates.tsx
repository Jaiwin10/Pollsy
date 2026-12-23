import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '../components/icons'
import { SiteFooter, SiteNav } from '../components/Site'
import { errMsg } from '../lib/api'
import { useAuth } from '../lib/auth'
import { KIND_LABEL, plural } from '../lib/format'
import { createFromTemplate, TEMPLATES, type Category, type Template } from '../lib/templates'
import { useToast } from '../lib/toast'

export default function Templates() {
  const [cat, setCat] = useState<Category | 'All'>('All')
  const [busy, setBusy] = useState<string | null>(null)
  const { user, ensure } = useAuth()
  const nav = useNavigate()
  const toast = useToast()
  const list = useMemo(() => TEMPLATES.map((t) => ({ t, acts: t.build() })), [])
  useEffect(() => { if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'center' }) }, [])
  const use = async (t: Template) => {
    setBusy(t.id)
    try {
      if (!user) await ensure()
      const r = await createFromTemplate(t)
      nav(`/app/rooms/${r.id}`)
    } catch (e) { toast(errMsg(e), 'error'); setBusy(null) }
  }
  return (
    <div className="page">
      <SiteNav />
      <main id="main" className="wrap page-main">
        <h1 className="h1">Templates</h1>
        <p className="lede">Open one, change whatever you like, and go live. No account needed to try.</p>
        <div className="seg" role="group" aria-label="Filter templates">
          {(['All', 'Teaching', 'Teams', 'Events', 'Fun'] as const).map((c) => <button key={c} aria-pressed={cat === c} onClick={() => setCat(c)}>{c}</button>)}
        </div>
        <div className="tpls">
          {list.filter(({ t }) => cat === 'All' || t.cat === cat).map(({ t, acts }) => (
            <article key={t.id} id={t.id} className="tpl-card" style={{ ['--c' as any]: t.color }}>
              <div><h2 className="h3">{t.title}</h2><p className="muted">{t.blurb}</p></div>
              <ol>{acts.map((a) => <li key={a.prompt}><span title={KIND_LABEL[a.kind]}><Icon name={a.kind} size={16} /></span>{a.prompt}</li>)}</ol>
              <div className="row between"><span className="faint">{plural(acts.length, 'question')}</span>
                <button className="btn btn-ink btn-sm" disabled={!!busy} onClick={() => use(t)}>{busy === t.id ? 'Setting it up…' : 'Use this template'}</button></div>
            </article>
          ))}
        </div>
      </main>
      <SiteFooter />
    </div>
  )
}
