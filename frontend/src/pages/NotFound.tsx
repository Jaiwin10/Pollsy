import { Link } from 'react-router-dom'
import Crowd from '../components/Crowd'
import { spell } from '../lib/crowd'

const lost = spell('404', (w, h) => ({ x: w * 0.06, y: h * 0.06, w: w * 0.88, h: h * 0.88 }))

export default function NotFound() {
  return (
    <div className="center-screen nf">
      <Crowd className="nf-crowd" former={lost} count={600} interactive outline />
      <h1 className="h2">There’s no page here</h1>
      <p className="muted">Looking for a room? Those live at a six-character code.</p>
      <div className="row gap-12"><Link className="btn btn-ink" to="/join">Enter a room code</Link><Link className="btn btn-ghost" to="/">Go to the home page</Link></div>
    </div>
  )
}
