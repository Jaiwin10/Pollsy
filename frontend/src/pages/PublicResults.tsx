import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ResultsView } from '../components/Results'
import { SiteFooter, SiteNav } from '../components/Site'
import { Empty, Spinner, StatusChip } from '../components/ui'
import { api, ApiError, errMsg } from '../lib/api'
import { KIND_LABEL, plural } from '../lib/format'
import type { PublicReport } from '../lib/types'

export default function PublicResults() {
  const { code = '' } = useParams()
  const [rep, setRep] = useState<PublicReport | null>(null)
  const [err, setErr] = useState<ApiError | Error | null>(null)
  const running = rep?.activities.some((a) => a.activity.status !== 'closed')
  useEffect(() => {
    let stop = false
    const load = () => api<PublicReport>(`/results/${code}`).then((r) => { if (!stop) setRep(r) }).catch((e) => { if (!stop && !rep) setErr(e) })
    void load()
    const t = window.setInterval(() => { if (!document.hidden) void load() }, 5000)
    if (rep && !running) window.clearInterval(t)
    return () => { stop = true; window.clearInterval(t) }
  }, [code, running]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (rep) document.title = `Results: ${rep.title}`; return () => { document.title = 'Pollsy' } }, [rep])
  return (
    <div className="page">
      <SiteNav />
      <main id="main" className="wrap page-main narrow">
        {err ? <Empty title="These results aren't public" body={errMsg(err)} art="room" action={<Link className="btn btn-ink" to="/">Make your own poll</Link>} />
          : !rep ? <div className="center-screen"><Spinner /></div> : (
            <>
              <h1 className="h1">{rep.title}</h1>
              <p className="muted pub-sub">{plural(rep.joined, 'person', 'people')} took part and gave {plural(rep.answers, 'answer')} on {new Date(rep.date).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.</p>
              {!rep.activities.length && <Empty title="No results to show yet" body="They'll appear here once the host closes a question." action={<Link className="btn btn-ink" to={`/j/${rep.code}`}>Join the room</Link>} />}
              {rep.activities.map(({ activity: a, results }) => (
                <article key={a.id} className="card pub-act">
                  <div className="row gap-8"><span className="chip">{KIND_LABEL[a.kind]}</span>{a.status !== 'closed' && <StatusChip status={a.status} />}<span className="faint">{plural(results.voters, 'answer')}</span></div>
                  {a.prompt !== rep.title && <h2 className="h3">{a.prompt}</h2>}
                  <ResultsView activity={a} results={results} orientation="horizontal" />
                </article>
              ))}
              <div className="pub-cta"><p><b>Got a question of your own?</b> Put it to your people in a few seconds.</p><Link className="btn btn-lime" to="/">Make your own poll</Link></div>
            </>
          )}
      </main>
      <SiteFooter />
    </div>
  )
}
