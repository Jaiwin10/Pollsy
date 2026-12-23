import { Link } from 'react-router-dom'
import { Mark, Wordmark } from './ui'
import { useAuth } from '../lib/auth'

/** Header and footer for the public pages. */
export function SiteNav() {
  const { user } = useAuth()
  return (
    <header className="land-nav">
      <div className="wrap row between gap-16">
        <Wordmark />
        <nav className="row gap-24 hide-sm land-links" aria-label="Main">
          <Link to="/templates">Templates</Link><a href="/#ways">What you can ask</a><a href="/#demo">Live demo</a><Link to="/join">Join a room</Link>
        </nav>
        <div className="row gap-8">
          {user && !user.guest ? <Link className="btn btn-ink btn-sm" to="/app">Your rooms</Link> : (
            <>
              {user && <Link className="btn btn-ghost btn-sm" to="/app">Your polls</Link>}
              <Link className="btn btn-ghost btn-sm hide-sm" to="/login">Sign in</Link>
              <Link className={`btn btn-ink btn-sm ${user ? 'hide-sm' : ''}`} to="/signup">Create account</Link>
            </>
          )}
        </div>
      </div>
    </header>
  )
}

export function SiteFooter({ onReplay }: { onReplay?: () => void }) {
  return (
    <footer className="land-foot">
      <div className="wrap row between gap-24 wrap-row">
        <div className="row gap-12"><Mark size={26} /><span>Your room. Your people.</span></div>
        <nav className="row gap-24 wrap-row" aria-label="Footer">
          <Link to="/templates">Templates</Link><Link to="/join">Join a room</Link><Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link>
          {onReplay && <button className="linklike" onClick={onReplay}>Replay intro</button>}
        </nav>
      </div>
    </footer>
  )
}
