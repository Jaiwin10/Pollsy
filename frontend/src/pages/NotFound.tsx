import { Link } from 'react-router-dom'
import { Mark } from '../components/ui'

export default function NotFound() {
  return (
    <div className="center-screen grain nf">
      <Mark size={56} />
      <h1 className="display nf-big">4<span className="lime">0</span>4</h1>
      <p className="lede">This page evaporated. Rooms live at a six-letter code — got one?</p>
      <div className="row gap-12"><Link className="btn btn-lime" to="/join">Join a room</Link><Link className="btn btn-ghost" to="/">Home</Link></div>
    </div>
  )
}
