/**
 * Starts the extensions of the open project: when the app starts with a project, when another
 * project is opened, when the user trusts the folder, and when the backend becomes ready.
 * Without this, activate() and save hooks only ran after Install, and were lost on restart.
 */
import { useStore } from '../store.js'
import { pathKey } from './paths.js'

export function startExtensionAutoload(store = useStore) {
  let last = null
  let queue = Promise.resolve()

  const check = (state) => {
    const key = state.rootPath ? pathKey(state.rootPath) : null
    const trusted = !!key && state.trustedFolders?.[key] === true
    const now = { key, trusted, backend: state.backendUrl || null }
    if (last && last.key === now.key && last.trusted === now.trusted && last.backend === now.backend) return
    const projectChanged = !last || last.key !== now.key
    last = now
    // One after the other, so a slow refresh never starts extensions of a project that was closed
    queue = queue.then(async () => {
      if (projectChanged) {
        const { extensionHost } = await import('./extensionHost.js')
        await extensionHost.unloadAll()
      }
      await store.getState().refreshExtensions({ activate: true })
    }).catch((e) => console.warn('[Extensions] Could not start the extensions:', e))
  }

  check(store.getState())
  return store.subscribe(check)
}
