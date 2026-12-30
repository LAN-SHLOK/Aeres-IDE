// Import tauri bridge safely - don't crash the whole app if Tauri isn't available
try {
  await import('./tauri-bridge.js')
} catch (e) {
  console.warn('[main] Tauri bridge unavailable, running in browser-only mode:', e.message)
  // Ensure window.electron exists as a minimal shim so App.jsx doesn't crash
  if (!window.electron) {
    window.electron = null
  }
}
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import './fonts.css'
import './index.css'
import { loader } from '@monaco-editor/react'
import { useStore } from './store.js'
import { startExtensionAutoload } from './utils/extensionAutoload.js'

window.electron?.ai?.choose(useStore.getState().editorSettings.ai)
startExtensionAutoload()

// Use the copy of Monaco bundled with the app (see vite.config.js) so the editor works offline.
loader.config({ paths: { vs: new URL('./monaco/vs', document.baseURI).href } })

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)

// Dismiss splash screen after React mounts. The animated splash in index.html waits
// for its intro to finish before fading out; fall back to removing it directly.
requestAnimationFrame(() => {
  if (window.aeresSplash) {
    window.aeresSplash.hide()
    return
  }
  const splash = document.getElementById('aeres-splash')
  if (splash) {
    splash.style.opacity = '0'
    setTimeout(() => splash.remove(), 400)
  }
})
