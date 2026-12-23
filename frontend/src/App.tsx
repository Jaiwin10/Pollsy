import { lazy, Suspense, useEffect, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import Landing from './pages/Landing'
import { useAuth } from './lib/auth'
import { Spinner } from './components/ui'
import Backdrop from './components/Backdrop'

const Join = lazy(() => import('./pages/Join'))
const Participant = lazy(() => import('./pages/Participant'))
const Present = lazy(() => import('./pages/Present'))
const Auth = lazy(() => import('./pages/Auth'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Studio = lazy(() => import('./pages/Studio'))
const Control = lazy(() => import('./pages/Control'))
const Recap = lazy(() => import('./pages/Recap'))
const Legal = lazy(() => import('./pages/Legal'))
const Templates = lazy(() => import('./pages/Templates'))
const Poll = lazy(() => import('./pages/Poll'))
const PublicResults = lazy(() => import('./pages/PublicResults'))
const Account = lazy(() => import('./pages/Account'))
const Admin = lazy(() => import('./pages/Admin'))
const Reset = lazy(() => import('./pages/Reset'))
const NotFound = lazy(() => import('./pages/NotFound'))

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  const loc = useLocation()
  if (loading) return <div className="full-h" style={{ display: 'grid', placeItems: 'center' }}><Spinner /></div>
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}`} replace />
  return <>{children}</>
}

function ScrollTop() {
  const { pathname } = useLocation()
  useEffect(() => { window.scrollTo(0, 0) }, [pathname])
  return null
}

export default function App() {
  return (
    <Suspense fallback={<div className="full-h" style={{ display: 'grid', placeItems: 'center' }}><Spinner /></div>}>
      <Backdrop />
      <ScrollTop />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/join" element={<Join />} />
        <Route path="/j/:code" element={<Participant />} />
        <Route path="/embed/:code" element={<Participant embed />} />
        <Route path="/results/:code" element={<PublicResults />} />
        <Route path="/templates" element={<Templates />} />
        <Route path="/reset" element={<Reset />} />
        <Route path="/present/:code" element={<Present />} />
        <Route path="/login" element={<Auth mode="login" />} />
        <Route path="/signup" element={<Auth mode="signup" />} />
        <Route path="/app" element={<Protected><Dashboard /></Protected>} />
        <Route path="/app/account" element={<Protected><Account /></Protected>} />
        <Route path="/app/admin" element={<Protected><Admin /></Protected>} />
        <Route path="/app/rooms/:id/poll" element={<Protected><Poll /></Protected>} />
        <Route path="/app/rooms/:id" element={<Protected><Studio /></Protected>} />
        <Route path="/app/rooms/:id/live" element={<Protected><Control /></Protected>} />
        <Route path="/app/rooms/:id/recap" element={<Protected><Recap /></Protected>} />
        <Route path="/privacy" element={<Legal page="privacy" />} />
        <Route path="/terms" element={<Legal page="terms" />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  )
}
