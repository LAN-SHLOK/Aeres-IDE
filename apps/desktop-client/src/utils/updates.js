import { useStore } from '../store.js'
import { askUser } from './ask.js'

const RELEASES = 'https://github.com/LAN-SHLOK/Aeres-IDE/releases'

const isNewer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map((n) => parseInt(n) || 0))
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

/** Compare this version with the newest release on GitHub and tell the user the result. */
export async function checkForUpdates() {
  const store = useStore.getState()
  try {
    const { getVersion } = await import('@tauri-apps/api/app')
    const current = await getVersion()
    const backendUrl = store.backendUrl || 'http://127.0.0.1:8008'
    const res = await fetch(`${backendUrl}/api/proxy/`, {
      headers: { 'x-proxy-target': 'https://api.github.com/repos/LAN-SHLOK/Aeres-IDE/releases/latest' },
    })
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
    const latest = (await res.json()).tag_name.replace(/^v/, '')
    if (!isNewer(latest, current)) {
      store.appendOutputLog('success', `You have the newest version (${current}).`)
    } else if (await askUser(`Version ${latest} is available. You have ${current}.\n\nOpen the download page?`)) {
      window.electron.fs.openExternal(RELEASES)
      return
    } else return
  } catch (err) {
    store.appendOutputLog('error', `Could not check for updates: ${err.message}`)
  }
  store.showOutputPanel()
}
