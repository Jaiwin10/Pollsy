import { Link } from 'react-router-dom'
import { Wordmark } from '../components/ui'

export default function Legal({ page }: { page: 'privacy' | 'terms' }) {
  return (
    <div className="legal">
      <header className="wrap row between" style={{ height: 72 }}><Wordmark /><Link className="link" to="/">Home</Link></header>
      <main className="wrap legal-body" id="main">
        {page === 'privacy' ? (
          <>
            <p className="eyebrow">Privacy</p>
            <h1 className="h1">What we keep, and why.</h1>
            <p className="lede">Pollsy is built so audiences can take part without handing over personal data.</p>
            <h2 className="h3">If you join a room</h2>
            <ul>
              <li>No account, email or phone number is needed. Your browser stores a random per-room token so you keep one vote per question.</li>
              <li>A display name is optional (unless a host requires one). Hosts see names only on questions they marked as not anonymous, and on Q&A posts.</li>
              <li>Your answers, questions and upvotes are stored so results are accurate and the host can review the session later. Reactions are stored only as totals.</li>
              <li>In a quiz, your display name (or a random nickname) and your score are shown to everyone in the room.</li>
              <li>Your IP address is used for rate limiting and appears in short-lived server logs. It is not stored with your answers.</li>
              <li>If you report a room, we keep what you wrote so we can look into it. The host can’t see it.</li>
            </ul>
            <h2 className="h3">If you host</h2>
            <ul>
              <li>You can start without an account. Guest polls are deleted after 30 days unless you create one.</li>
              <li>We store your name, email and a one-way hash of your password, never the password itself.</li>
              <li>Your rooms and results stay until you delete them. Deleting a room, or your account, deletes the answers, questions and history right away.</li>
              <li>If you share results publicly, anyone with the link sees the questions and totals. Never names or individual answers.</li>
              <li>If AI features are enabled, the text you submit for drafting, wording checks or summaries, plus the room’s totals and top audience questions for summaries, is sent to the configured AI provider (Google Gemini) to generate a response. Participant names are not included.</li>
            </ul>
            <h2 className="h3">Cookies</h2>
            <p>One essential, httpOnly session cookie keeps hosts signed in. There are no advertising or tracking cookies.</p>
          </>
        ) : (
          <>
            <p className="eyebrow">Terms</p>
            <h1 className="h1">The short version.</h1>
            <ul>
              <li>Use Pollsy to run sessions for people who chose to be there. Don’t use it to harass, deceive or collect data people didn’t agree to give.</li>
              <li>Hosts are responsible for the questions they ask and for moderating their rooms. Pollsy provides word hiding, question moderation and anonymous-by-default activities to help.</li>
              <li>The service is provided as is, without uptime guarantees. Export anything important as CSV.</li>
              <li>Don’t ask for passwords, payment details or other sensitive information.</li>
              <li>Pollsy isn’t built for elections or anything legally binding. Someone determined can vote from more than one device.</li>
              <li>Anyone in a room can report it. We remove rooms that break these terms, and may close the accounts behind them.</li>
            </ul>
          </>
        )}
        <p className="faint" style={{ marginTop: 48 }}>Questions? Contact whoever runs this Pollsy site.</p>
      </main>
    </div>
  )
}
