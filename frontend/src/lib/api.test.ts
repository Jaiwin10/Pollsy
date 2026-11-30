import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, newRequestId } from './api'

afterEach(() => vi.restoreAllMocks())

describe('api client', () => {
  it('sends JSON with a bearer token and parses the reply', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ ok: 1 }), { status: 200 }))
    const r = await api<{ ok: number }>('/live/react', { token: 'tok', body: { e: '🔥' } })
    expect(r.ok).toBe(1)
    const [url, init] = spy.mock.calls[0]
    expect(url).toBe('/api/live/react')
    expect((init as RequestInit).method).toBe('POST')
    expect((init as any).headers.Authorization).toBe('Bearer tok')
  })
  it('turns server errors into ApiError with the server message', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'closed', message: 'Voting has closed.' } }), { status: 409 }))
    await expect(api('/x')).rejects.toMatchObject({ status: 409, code: 'closed', message: 'Voting has closed.' })
  })
  it('reports network failures as status 0 so votes can retry', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    const err: any = await api('/x').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(0)
  })
  it('makes request ids the server accepts', () => {
    const id = newRequestId()
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(newRequestId()).not.toBe(id)
  })
})
