export const COLORS = ['#d4ff3a', '#ff5c39', '#b8a4ff', '#7fd3ff', '#ffd84d', '#ff8ad8', '#5fe3b4', '#3a5bff', '#f3ede0', '#ff9b83']
export const colorFor = (i: number) => COLORS[i % COLORS.length]

export const KIND_LABEL: Record<string, string> = {
  choice: 'Pick one', multi: 'Pick many', scale: 'Scale', rank: 'Rank', words: 'Word cloud',
}
export const KIND_BLURB: Record<string, string> = {
  choice: 'One answer each. Fast, decisive, great for openers.',
  multi: 'Choose several. Shows overlap in what people care about.',
  scale: 'Rate it. Confidence checks, NPS, how-did-that-land.',
  rank: 'Order the options. Priorities without the shouting.',
  words: 'Short answers bloom into a live word cloud.',
}

export const formatCode = (c: string) => (c.length === 6 ? `${c.slice(0, 3)} ${c.slice(3)}` : c)

export function fmtNum(n: number) {
  if (n >= 10000) return `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k`
  return n.toLocaleString()
}

export function timeAgo(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export function duration(s: number) {
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export const joinUrl = (code: string) => `${location.origin}/j/${code}`
export const presentUrl = (code: string, key: string) => `${location.origin}/present/${code}?k=${encodeURIComponent(key)}`

export const reducedMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
