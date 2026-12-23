import { type ReactNode, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Wordmark } from './ui'
import { useAuth } from '../lib/auth'

export function AppShell({ children, actions, wide }: { children: ReactNode; actions?: ReactNode; wide?: boolean }) {
  const { user, logout } = useAuth()
  const [menu, setMenu] = useState(false)
  const nav = useNavigate()
  return (
    <div className="app">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="topbar">
        <div className={`${wide ? 'wrap-wide' : 'wrap'} topbar-inner`}>
          <Wordmark to="/app" />
          <nav className="row gap-16 hide-sm" aria-label="App">
            <Link to="/app" className="nav-link">Rooms</Link>
            <Link to="/templates" className="nav-link">Templates</Link>
            <Link to="/join" className="nav-link">Join</Link>
          </nav>
          <div className="grow" />
          {actions}
          <div className="user-menu">
            <button className="avatar" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} aria-label="Account menu">
              {(user?.name ?? '?').slice(0, 1).toUpperCase()}
            </button>
            {menu && (
              <div className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
                <div className="menu-head"><strong>{user?.name}</strong><span className="faint">{user?.guest ? 'Not signed up yet' : user?.email}</span></div>
                <Link role="menuitem" to="/app" onClick={() => setMenu(false)}>Your rooms</Link>
                <Link role="menuitem" to="/" onClick={() => setMenu(false)}>Home page</Link>
                <Link role="menuitem" to="/app/account" onClick={() => setMenu(false)}>Account</Link>
                {user?.admin && <Link role="menuitem" to="/app/admin" onClick={() => setMenu(false)}>Site admin</Link>}
                {user?.guest ? <Link role="menuitem" to="/signup" onClick={() => setMenu(false)}>Create account</Link>
                  : <button role="menuitem" onClick={async () => { await logout(); nav('/') }}>Sign out</button>}
              </div>
            )}
          </div>
        </div>
      </header>
      <main id="main">{children}</main>
    </div>
  )
}
