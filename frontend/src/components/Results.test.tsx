import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ResultsView } from './Results'
import type { Activity, Results } from '../lib/types'

const base: Activity = {
  id: 'a1', order: 0, kind: 'choice', prompt: 'Tabs or spaces?', status: 'closed', screenHidden: false,
  options: [{ id: 'o1', label: 'Tabs' }, { id: 'o2', label: 'Spaces' }],
  settings: { anonymous: true, allowChange: false, results: 'live', timerSec: 0 },
}

describe('ResultsView', () => {
  it('renders each answer as an accessible vessel and stamps the winner when closed', () => {
    const r: Results = { voters: 4, options: [{ id: 'o1', label: 'Tabs', count: 1, pct: 25 }, { id: 'o2', label: 'Spaces', count: 3, pct: 75 }] }
    render(<ResultsView activity={base} results={r} orientation="horizontal" />)
    expect(screen.getByRole('img', { name: 'Spaces: 3 (75%)' })).toBeTruthy()
    expect(screen.getByLabelText("The room's pick")).toBeTruthy()
  })
  it('renders nothing when results are withheld', () => {
    const { container } = render(<ResultsView activity={base} results={null} />)
    expect(container.innerHTML).toBe('')
  })
  it('shows a scale average', () => {
    const a: Activity = { ...base, kind: 'scale', options: null, settings: { ...base.settings, scaleMin: 1, scaleMax: 5 } }
    render(<ResultsView activity={a} results={{ voters: 2, scale: { min: 1, max: 5, average: 4.5, buckets: [0, 0, 0, 1, 1] } }} />)
    expect(screen.getByText(/average of 1–5/)).toBeTruthy()
  })
})
