import { useStore } from '../store.js'
import { debugCommand } from './dapClient.js'

/** F5, F10 and F11 like in VS Code. Returns true when the key was used. */
export function handleDebugKeys(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return false
  const active = useStore.getState().debugState !== 'idle'
  const send = (name) => window.dispatchEvent(new CustomEvent(name))
  if (e.key === 'F5') {
    e.preventDefault() // never reload the window
    if (e.shiftKey) send('aeres:debug-stop')
    else if (active) debugCommand('continue')
    else send('aeres:debug-start')
    return true
  }
  if (!active || (e.key !== 'F10' && e.key !== 'F11')) return false
  e.preventDefault()
  debugCommand(e.key === 'F10' ? 'next' : e.shiftKey ? 'stepOut' : 'stepIn')
  return true
}
