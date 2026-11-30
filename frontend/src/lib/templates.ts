import type { ActivityInput } from './types'

const base = { anonymous: true, allowChange: true, results: 'live' as const, timerSec: 0 }
const opts = (...l: string[]) => l.map((label) => ({ id: '', label }))

export interface Template { id: string; title: string; blurb: string; color: string; activities: ActivityInput[] }

/** Starter rooms so a first-time host is one click from something real. */
export const TEMPLATES: Template[] = [
  {
    id: 'class', title: 'Class check-in', blurb: 'Mood, understanding, muddiest point.', color: 'var(--lime)',
    activities: [
      { kind: 'scale', prompt: 'How well do you understand today’s topic so far?', options: [], settings: { ...base, scaleMin: 1, scaleMax: 5, minLabel: 'Lost', maxLabel: 'Could teach it' } },
      { kind: 'choice', prompt: 'Which part should we revisit?', options: opts('The definitions', 'The worked example', 'The proof', 'All clear'), settings: base },
      { kind: 'words', prompt: 'One word for how today’s class felt', options: [], settings: { ...base, maxWords: 1 } },
    ],
  },
  {
    id: 'retro', title: 'Team retro', blurb: 'Celebrate, prioritise, commit.', color: 'var(--coral)',
    activities: [
      { kind: 'words', prompt: 'Describe this sprint in one or two words', options: [], settings: { ...base, maxWords: 2 } },
      { kind: 'rank', prompt: 'What should we fix first?', options: opts('Flaky tests', 'Slow reviews', 'Unclear specs', 'Too many meetings'), settings: base },
      { kind: 'scale', prompt: 'How sustainable was our pace?', options: [], settings: { ...base, scaleMin: 1, scaleMax: 5, minLabel: 'Burning out', maxLabel: 'Totally fine' } },
    ],
  },
  {
    id: 'talk', title: 'Conference talk', blurb: 'Warm-up, opinion, takeaway.', color: 'var(--lavender)',
    activities: [
      { kind: 'choice', prompt: 'Where are you joining from?', options: opts('Same city', 'Same country', 'Another country', 'Online'), settings: base },
      { kind: 'multi', prompt: 'Which of these are you already using at work?', options: opts('AI assistants', 'Feature flags', 'Design systems', 'Observability'), settings: { ...base, maxPicks: 4 } },
      { kind: 'scale', prompt: 'How likely are you to try this next week?', options: [], settings: { ...base, scaleMin: 0, scaleMax: 10, minLabel: 'No chance', maxLabel: 'Already planning it' } },
    ],
  },
]
