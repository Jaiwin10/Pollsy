import { describe, expect, it } from 'vitest'
import { colorFor, duration, fmtNum, formatCode, timeAgo } from './format'

describe('format helpers', () => {
  it('splits room codes for reading aloud', () => {
    expect(formatCode('7KQ4ZP')).toBe('7KQ 4ZP')
    expect(formatCode('ABC')).toBe('ABC')
  })
  it('compacts big numbers', () => {
    expect(fmtNum(999)).toBe('999')
    expect(fmtNum(12500)).toBe('12.5k')
    expect(fmtNum(250000)).toBe('250k')
  })
  it('formats durations', () => {
    expect(duration(42)).toBe('42s')
    expect(duration(600)).toBe('10m')
    expect(duration(3900)).toBe('1h 5m')
  })
  it('describes recent times', () => {
    expect(timeAgo(new Date().toISOString())).toBe('just now')
    expect(timeAgo(new Date(Date.now() - 5 * 60000).toISOString())).toBe('5m ago')
  })
  it('cycles a stable data palette', () => {
    expect(colorFor(0)).toBe(colorFor(10))
    expect(colorFor(0)).not.toBe(colorFor(1))
  })
})
