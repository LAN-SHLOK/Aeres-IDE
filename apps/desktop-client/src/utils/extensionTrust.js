import { askUser } from './ask.js'

const KEY = 'aeres-trusted-extensions'

async function fingerprint(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Answered "Don't run" in this session. When the app starts extensions by itself (a project was
// opened), these are not asked about again. Clicking Run or Enable still asks.
const declined = new Set()

/** Extension code can do everything the app can. Ask once per extension, and again when its code changes. */
export async function isExtensionTrusted(id, code, { askOnce = false } = {}) {
  let trusted = []
  try { trusted = JSON.parse(localStorage.getItem(KEY)) || [] } catch { /* damaged list: ask again */ }
  const mark = `${id}:${await fingerprint(code)}`
  if (trusted.includes(mark)) return true
  if (askOnce && declined.has(mark)) return false
  const allowed = await askUser(
    `Run the extension "${id}"?\n\nExtensions can read, change and delete your files. Only continue if you trust the author of this project and extension.`,
    { ok: 'Run extension', cancel: "Don't run" }
  )
  if (allowed) localStorage.setItem(KEY, JSON.stringify([...trusted, mark]))
  else declined.add(mark)
  return allowed
}
