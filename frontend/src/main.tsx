import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { AuthProvider } from './lib/auth'
import { ToastProvider } from './lib/toast'
import './styles/global.css'
import './styles/components.css'
import './styles/landing.css'
import './styles/app.css'
import './styles/theme.css'

// Liquid button fill originates where the pointer enters.
document.addEventListener('pointerover', (e) => {
  const b = (e.target as HTMLElement).closest?.('.btn') as HTMLElement | null
  if (!b) return
  const r = b.getBoundingClientRect()
  b.style.setProperty('--mx', `${e.clientX - r.left}px`)
  b.style.setProperty('--my', `${e.clientY - r.top}px`)
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <App />
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
