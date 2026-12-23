import { describe, expect, it } from 'vitest'
import { columns, podium, rows, split } from './crowd'

const full = (w: number, h: number) => ({ x: 0, y: 0, w, h })

describe('crowd formations', () => {
  it('splits people by share without losing anyone', () => {
    expect(split(10, [1, 1, 1])).toEqual([4, 3, 3])
    expect(split(7, [0, 0]).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(7)
    expect(split(100, [54, 23, 8, 15])).toEqual([54, 23, 8, 15])
  })
  it('keeps everyone inside the stage, bigger share = taller column', () => {
    for (const f of [columns([60, 30, 10], full), rows([5, 3, 2], full), podium(full)]) {
      const p = f(600, 800, 400)
      for (let i = 0; i < 600; i++) {
        expect(p.x[i]).toBeGreaterThan(-20); expect(p.x[i]).toBeLessThan(820)
        expect(p.y[i]).toBeGreaterThan(-20); expect(p.y[i]).toBeLessThan(420)
      }
    }
    const p = columns([60, 30, 10], full)(600, 800, 400)
    const top = (c: number) => Math.min(...Array.from(p.y).filter((_, i) => p.c[i] === c))
    expect(top(0)).toBeLessThan(top(1))
    expect(top(1)).toBeLessThan(top(2))
  })
})
