import { motion } from 'framer-motion'
import type { Leaderboard as LB, LeaderEntry } from '../lib/types'
import { plural } from '../lib/format'
import { AnimatedNumber } from './Results'

function Row({ e, me }: { e: LeaderEntry; me?: boolean }) {
  return (
    <motion.li layout className={`lb-row ${me ? 'me' : ''} r${e.rank}`} initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }}
      transition={{ type: 'spring', stiffness: 260, damping: 28, delay: Math.min(e.rank, 10) * 0.05 }}>
      <span className="lb-rank num">{e.rank}</span>
      <span className="lb-name">{e.name}{me && <span className="mine-tag">you</span>}</span>
      {e.moved !== 0 && <span className={`lb-moved ${e.moved > 0 ? 'up' : 'down'}`} aria-label={e.moved > 0 ? `up ${e.moved}` : `down ${-e.moved}`}>{e.moved > 0 ? '▲' : '▼'}{Math.abs(e.moved)}</span>}
      {e.gained > 0 && <span className="lb-gain">+{e.gained}</span>}
      <span className="lb-pts num"><AnimatedNumber value={e.points} /></span>
    </motion.li>
  )
}

export function Leaderboard({ lb, title = 'Leaderboard', limit = 10, size = 'md' }: { lb: LB; title?: string; limit?: number; size?: 'md' | 'xl' }) {
  const top = lb.top.slice(0, limit)
  const meShown = lb.me && top.some((e) => e.rank === lb.me!.rank)
  return (
    <section className={`lb ${size}`} aria-label={title}>
      <div className="lb-head"><h2 className="h3">{title}</h2><span className="faint">{plural(lb.players, 'player')}</span></div>
      <ol className="lb-list">
        {top.map((e) => <Row key={e.name + e.rank} e={e} me={lb.me?.rank === e.rank} />)}
        {lb.me && !meShown && <Row e={lb.me} me />}
      </ol>
    </section>
  )
}
