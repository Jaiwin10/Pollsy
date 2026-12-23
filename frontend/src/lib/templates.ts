import { api } from './api'
import type { ActivityInput, HostRoom, Option } from './types'

const base = { anonymous: true, allowChange: true, results: 'live' as const, timerSec: 0 }
const opts = (...l: string[]): Option[] => l.map((label) => ({ id: '', label }))

export const newOptionId = () => Array.from({ length: 6 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)]).join('')

const choice = (prompt: string, ...o: string[]): ActivityInput => ({ kind: 'choice', prompt, options: opts(...o), settings: base })
const multi = (prompt: string, maxPicks: number, ...o: string[]): ActivityInput => ({ kind: 'multi', prompt, options: opts(...o), settings: { ...base, maxPicks } })
const rank = (prompt: string, ...o: string[]): ActivityInput => ({ kind: 'rank', prompt, options: opts(...o), settings: base })
const words = (prompt: string, maxWords = 1): ActivityInput => ({ kind: 'words', prompt, options: [], settings: { ...base, maxWords } })
const scale = (prompt: string, minLabel: string, maxLabel: string, scaleMin = 1, scaleMax = 5): ActivityInput => ({ kind: 'scale', prompt, options: [], settings: { ...base, scaleMin, scaleMax, minLabel, maxLabel } })
/** The first answer is the right one; the order is shuffled every time. */
const quiz = (prompt: string, explain: string, right: string, ...wrong: string[]): ActivityInput => {
  const o = [right, ...wrong].map((label) => ({ id: newOptionId(), label }))
  const correct = [o[0].id]
  return { kind: 'quiz', prompt, options: o.map((v) => [Math.random(), v] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]), settings: { ...base, anonymous: false, allowChange: false, results: 'on_close', timerSec: 20, correct, explain } }
}

export type Category = 'Teaching' | 'Teams' | 'Events' | 'Fun'
export interface Template { id: string; title: string; blurb: string; cat: Category; color: string; build: () => ActivityInput[] }

/** Starter rooms so a first-time host is one click from something real. */
export const TEMPLATES: Template[] = [
  { id: 'class', title: 'Class check-in', blurb: 'Find out who’s lost before you move on.', cat: 'Teaching', color: 'var(--lime)', build: () => [
    scale('How well do you understand today’s topic so far?', 'Lost', 'Could teach it'),
    choice('Which part should we revisit?', 'The definitions', 'The worked example', 'The proof', 'All clear'),
    words('One word for how today’s class felt'),
  ] },
  { id: 'science', title: 'Science quiz', blurb: 'Five quick questions with a leaderboard.', cat: 'Teaching', color: 'var(--sky)', build: () => [
    quiz('Which planet has the shortest day?', 'Jupiter spins once in just under ten hours.', 'Jupiter', 'Mercury', 'Mars', 'Earth'),
    quiz('What do plants take in for photosynthesis?', 'They use carbon dioxide and water, and give off oxygen.', 'Carbon dioxide', 'Oxygen', 'Nitrogen', 'Helium'),
    quiz('Which is the largest organ of the human body?', 'An adult’s skin covers close to two square metres.', 'Skin', 'Liver', 'Lungs', 'Brain'),
    quiz('What is the chemical symbol for gold?', 'Au comes from the Latin word aurum.', 'Au', 'Ag', 'Go', 'Gd'),
    quiz('Roughly how long does sunlight take to reach Earth?', 'It covers about 150 million km in a little over eight minutes.', '8 minutes', '8 seconds', '8 hours', '8 days'),
  ] },
  { id: 'exit', title: 'Exit ticket', blurb: 'What stuck, and what still needs work.', cat: 'Teaching', color: 'var(--mint)', build: () => [
    words('The most important idea from today, in a word or two', 2),
    scale('How ready do you feel for the homework?', 'Not yet', 'Bring it on'),
    choice('What would help most next time?', 'More examples', 'More practice time', 'Slower pace', 'Harder problems'),
  ] },
  { id: 'retro', title: 'Team retro', blurb: 'How it went, and what to fix first.', cat: 'Teams', color: 'var(--coral)', build: () => [
    words('Describe this sprint in one or two words', 2),
    rank('What should we fix first?', 'Flaky tests', 'Slow reviews', 'Unclear specs', 'Too many meetings'),
    scale('How sustainable was our pace?', 'Burning out', 'Totally fine'),
  ] },
  { id: 'decide', title: 'Decide together', blurb: 'Turn a long debate into a clear priority.', cat: 'Teams', color: 'var(--butter)', build: () => [
    multi('Which of these matter most to you?', 2, 'Speed', 'Quality', 'Cost', 'Simplicity'),
    rank('Put the options in order', 'Option one', 'Option two', 'Option three'),
    scale('How comfortable are you with where we landed?', 'Not at all', 'Fully on board'),
  ] },
  { id: 'allhands', title: 'All-hands pulse', blurb: 'An honest read on the whole company.', cat: 'Teams', color: 'var(--lavender)', build: () => [
    scale('How clear are our goals for this quarter?', 'Foggy', 'Crystal clear'),
    choice('What would you like to hear more about?', 'Product roadmap', 'Customers', 'Company finances', 'Hiring plans'),
    words('One word for the mood on your team'),
  ] },
  { id: 'talk', title: 'Conference talk', blurb: 'Warm up, get opinions, end on a takeaway.', cat: 'Events', color: 'var(--lavender)', build: () => [
    choice('Where are you joining from?', 'Same city', 'Same country', 'Another country', 'Online'),
    multi('Which of these are you already using at work?', 4, 'AI assistants', 'Feature flags', 'Design systems', 'Observability'),
    scale('How likely are you to try this next week?', 'No chance', 'Already planning it', 0, 10),
  ] },
  { id: 'judge', title: 'Demo day voting', blurb: 'Let the audience pick the winner.', cat: 'Events', color: 'var(--pink)', build: () => [
    choice('Which demo should win?', 'Team one', 'Team two', 'Team three', 'Team four'),
    choice('Which was the most original idea?', 'Team one', 'Team two', 'Team three', 'Team four'),
  ] },
  { id: 'feedback', title: 'Event feedback', blurb: 'Ask while people are still in their seats.', cat: 'Events', color: 'var(--sky)', build: () => [
    scale('How likely are you to recommend this event?', 'Not likely', 'Very likely', 0, 10),
    choice('What was the best part?', 'The talks', 'The people', 'The workshops', 'The food'),
    words('One thing we should change next time', 2),
  ] },
  { id: 'trivia', title: 'Friday trivia', blurb: 'Bragging rights for the whole team.', cat: 'Fun', color: 'var(--butter)', build: () => [
    quiz('Which country has the most time zones?', 'France has twelve, thanks to its overseas territories.', 'France', 'Russia', 'United States', 'China'),
    quiz('How many hearts does an octopus have?', 'Two pump blood through the gills and one serves the rest of the body.', 'Three', 'One', 'Two', 'Eight'),
    quiz('How many keys are on a standard piano?', '52 white keys and 36 black ones.', '88', '76', '92', '100'),
    quiz('What is a group of crows called?', 'The name goes back to the 15th century.', 'A murder', 'A parliament', 'A gaggle', 'A pride'),
  ] },
  { id: 'icebreak', title: 'Icebreaker', blurb: 'Get a quiet room talking in two minutes.', cat: 'Fun', color: 'var(--lime)', build: () => [
    choice('Pick your superpower', 'Teleporting', 'Reading minds', 'Pausing time', 'Never needing sleep'),
    words('What are you snacking on this week?', 2),
    choice('Early bird or night owl?', 'Early bird', 'Night owl', 'Permanently tired'),
  ] },
  { id: 'dinner', title: 'Where do we eat?', blurb: 'Settle it before everyone gets cranky.', cat: 'Fun', color: 'var(--coral)', build: () => [
    multi('What are you in the mood for?', 2, 'Indian', 'Italian', 'Chinese', 'Mexican', 'Anything, I’m starving'),
    choice('How far will we travel for it?', 'Walking distance', 'A short ride', 'Across town'),
  ] },
]

/** Create a room from a template and return it. */
export async function createFromTemplate(t: Template): Promise<HostRoom> {
  const { room } = await api<{ room: HostRoom }>('/rooms', { body: { title: t.title } })
  for (const a of t.build()) await api(`/rooms/${room.id}/activities`, { body: a })
  return room
}
