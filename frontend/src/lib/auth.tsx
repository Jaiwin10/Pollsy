import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api } from './api'
import type { User } from './types'

interface AuthCtx {
  user: User | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  register: (name: string, email: string, password: string) => Promise<void>
  logout: () => Promise<void>
  /** Make sure there is a session, creating a guest one if needed. */
  ensure: () => Promise<User>
  setUser: (u: User | null) => void
}

const Ctx = createContext<AuthCtx | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api<{ user: User }>('/auth/me')
      .then((r) => setUser(r.user))
      .catch(() => setUser(null))
      .finally(() => setLoading(false))
  }, [])

  const login = useCallback(async (email: string, password: string) => {
    const r = await api<{ user: User }>('/auth/login', { body: { email, password } })
    setUser(r.user)
  }, [])
  const register = useCallback(async (name: string, email: string, password: string) => {
    const r = await api<{ user: User }>('/auth/register', { body: { name, email, password } })
    setUser(r.user)
  }, [])
  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined)
    setUser(null)
  }, [])

  const ensure = useCallback(async () => {
    const r = await api<{ user: User }>('/auth/guest', { body: {} })
    setUser(r.user)
    return r.user
  }, [])

  return <Ctx.Provider value={{ user, loading, login, register, logout, ensure, setUser }}>{children}</Ctx.Provider>
}

export function useAuth() {
  const c = useContext(Ctx)
  if (!c) throw new Error('useAuth outside AuthProvider')
  return c
}
