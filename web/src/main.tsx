import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { App } from './App'
import { installDropGuard } from './dropGuard'
import './styles/tokens.css'
import './styles/app.css'

installDropGuard(window) // a file dropped beside a drop target must not open in the window and leave the app

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
