import type { ReactNode } from 'react'

const I: Record<string, ReactNode> = {
  choice: <><circle cx="10" cy="10" r="7" /><circle cx="10" cy="10" r="2.8" fill="currentColor" stroke="none" /></>,
  multi: <><rect x="3" y="3" width="14" height="14" rx="4" /><path d="m6.8 10.2 2.3 2.3 4.2-4.8" /></>,
  scale: <><path d="M3 10h14" /><circle cx="12.5" cy="10" r="2.6" fill="currentColor" stroke="none" /><path d="M3 7.5v5M17 7.5v5" /></>,
  rank: <path d="M3 5h14M3 10h10M3 15h6" />,
  words: <path d="M3 5.5h6M12 5.5h5M3 10h9M15 10h2M3 14.5h4M10 14.5h7" />,
  quiz: <><path d="M6 3.5h8v4a4 4 0 0 1-8 0zM10 11.5V15M6.8 16.5h6.4" /><path d="M6 5H3.5c0 2.4 1 3.8 2.8 4M14 5h2.5c0 2.4-1 3.8-2.8 4" /></>,
  check: <path d="m4 10.5 4 4 8-9" />,
  cross: <path d="m5 5 10 10M15 5 5 15" />,
  plus: <path d="M10 4v12M4 10h12" />,
  up: <path d="M10 16V5M5 9.5 10 4.5l5 5" />,
  down: <path d="M10 4v11M5 10.5l5 5 5-5" />,
  copy: <><rect x="7" y="7" width="10" height="10" rx="2.5" /><path d="M4.5 13H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v.5" /></>,
  share: <path d="M10 12.5V3.5M6.5 6.5 10 3l3.5 3.5M4 11v4.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V11" />,
  flag: <path d="M5 17V3.5h9l-1.8 3.3L14 10H5" />,
  spark: <path d="M10 3c.6 4.2 2.8 6.4 7 7-4.2.6-6.4 2.8-7 7-.6-4.2-2.8-6.4-7-7 4.2-.6 6.4-2.8 7-7z" />,
  person: <><circle cx="10" cy="6.5" r="3.2" /><path d="M3.8 17c.5-3.6 2.9-5.4 6.2-5.4s5.7 1.8 6.2 5.4" /></>,
}

export function Icon({ name, size = 18 }: { name: keyof typeof I | string; size?: number }) {
  return <svg className="ico" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{I[name]}</svg>
}
