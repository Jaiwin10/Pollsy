// localStorage can throw (private mode, blocked storage) — never let that break the app.
export const store = {
  get(key: string): string | null {
    try { return localStorage.getItem(key) } catch { return null }
  },
  set(key: string, value: string) {
    try { localStorage.setItem(key, value) } catch { /* ignore */ }
  },
  del(key: string) {
    try { localStorage.removeItem(key) } catch { /* ignore */ }
  },
}

export const tokenKey = (code: string) => `pollsy.p.${code.toUpperCase()}`
