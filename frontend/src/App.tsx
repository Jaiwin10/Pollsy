import { lazy, Suspense, useEffect, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import Landing from './pages/Landing'
import { useAuth } from './lib/auth'
import { Spinner } from './components/ui'
import Ambient from './components/Ambient'

const Join = lazy(() => import('./pages/Join'))
const Participant = lazy(() => import('./pages/Participant'))
const Present = lazy(() => import('./pages/Present'))
const Auth = lazy(() => import('./pages/Auth'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Studio = lazy(() => import('./pages/Studio'))
const Control = lazy(() => import('./pages/Control'))
const Recap = lazy(() => import('./pages/Recap'))
const Legal = lazy(() => import('./pages/Legal'))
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
  const { pathname } = useLocation()
  const quiet = pathname !== '/' && !pathname.startsWith('/join') && pathname !== '/login' && pathname !== '/signup'
  return (
    <Suspense fallback={<div className="full-h" style={{ display: 'grid', placeItems: 'center' }}><Spinner /></div>}>
      <Ambient quiet={quiet} />
      <ScrollTop />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/join" element={<Join />} />
        <Route path="/j/:code" element={<Participant />} />
        <Route path="/present/:code" element={<Present />} />
        <Route path="/login" element={<Auth mode="login" />} />
        <Route path="/signup" element={<Auth mode="signup" />} />
        <Route path="/app" element={<Protected><Dashboard /></Protected>} />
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
