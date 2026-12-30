/** Normalise a path for comparisons only (Windows paths are case-insensitive). */
export function pathKey(p) {
  const s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-zA-Z]:/.test(s) || s.startsWith('//') ? s.toLowerCase() : s
}

export const samePath = (a, b) => pathKey(a) === pathKey(b)

export const isAbsolutePath = (p) => /^([a-zA-Z]:[\\/]|[\\/])/.test(p || '')

export const baseName = (p) => String(p || '').split(/[/\\]/).pop()

const DB_EXTENSIONS = ['.db', '.sqlite', '.sqlite3', '.s3db', '.sl3']

/** Database files are binary: they are shown in DatabaseViewer and never saved as text. */
export function isDatabaseFile(name) {
  const lower = String(name || '').toLowerCase()
  return DB_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/** Compare text without caring about line endings or a byte order mark. */
export const sameText = (a, b) => {
  const norm = (t) => String(t ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  return norm(a) === norm(b)
}
