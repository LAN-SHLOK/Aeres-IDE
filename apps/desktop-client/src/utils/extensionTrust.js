import { askUser } from './ask.js'

const KEY = 'aeres-trusted-extensions'

async function fingerprint(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Extension code can do everything the app can. Ask once per extension, and again when its code changes. */
export async function isExtensionTrusted(id, code) {
  let trusted = []
  try { trusted = JSON.parse(localStorage.getItem(KEY)) || [] } catch { /* damaged list: ask again */ }
  const mark = `${id}:${await fingerprint(code)}`
  if (trusted.includes(mark)) return true
  const allowed = await askUser(
    `Run the extension "${id}"?\n\nExtensions can read, change and delete your files. Only continue if you trust the author of this project and extension.`,
    { ok: 'Run extension', cancel: "Don't run" }
  )
  if (allowed) localStorage.setItem(KEY, JSON.stringify([...trusted, mark]))
  return allowed
}
