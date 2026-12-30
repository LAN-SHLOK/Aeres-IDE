import { invoke } from '@tauri-apps/api/core'
import { open as dialogOpen, save as dialogSave } from '@tauri-apps/plugin-dialog'
import { type as osType, platform as osPlatform } from '@tauri-apps/plugin-os'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { aiHeaders } from './utils/aiProviders.js'
import { isTrusted } from './utils/trust.js'

// Cache platform info synchronously at load time
let _isMac = false
let _platform = 'windows'
let terminalProfiles = null // promise of the detected terminal profiles
try {
  _isMac = osType() === 'macos'
  _platform = osPlatform()
} catch (e) {
  console.warn('[tauri-bridge] Could not detect OS type:', e)
}

// Secret shared with the backend for this session. The backend refuses calls without it,
// so web pages and other programs cannot use its API. Empty when the backend runs by hand.
const sessionToken = await invoke('get_backend_token').catch(() => '')
let backendPort = null
const plainFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input?.url || String(input)
  const [, port, path] = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)(\/[^?]*)/.exec(url) || []
  if (!port) return plainFetch(input, init)
  if (!backendPort) backendPort = await invoke('get_backend_port').catch(() => null)
  if (Number(port) !== backendPort) return plainFetch(input, init) // the user's own local server
  const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined))
  if (sessionToken) headers.set('x-aeres-token', sessionToken)
  if (isAiCall(path)) for (const [name, value] of Object.entries(currentAiHeaders())) headers.set(name, value)
  // Whose AI usage the backend counts: the signed-in email, else 'local'
  if (path.startsWith('/api/')) headers.set('x-aeres-profile', encodeURIComponent(localStorage.getItem('aeres-email') || 'local'))
  return plainFetch(input, { ...init, headers })
}

// Passwords and tokens live in the password store of the system. They are read once at start,
// so the rest of the app can use them without waiting.
const secretCache = {}
let secretStoreWorks = true
const setSecret = async (name, value) => {
  secretCache[name] = value || ''
  await invoke('set_secret', { name, value: value || '' })
}

/** Older versions kept these as plain text in localStorage: move them once. */
async function moveOldSecret(name, value, forget) {
  if (value && !secretCache[name]) await setSecret(name, value)
  forget()
}

async function loadSecrets() {
  const readState = () => { try { return JSON.parse(localStorage.getItem('aeres-ide-state')) } catch { return null } }
  try {
    for (const name of ['login', 'git', 'groq', 'ai']) secretCache[name] = (await invoke('get_secret', { name })) || ''
    await moveOldSecret('login', localStorage.getItem('aeres-token'), () => localStorage.removeItem('aeres-token'))
    await moveOldSecret('git', localStorage.getItem('aeres-git-auth'), () => localStorage.removeItem('aeres-git-auth'))
    await moveOldSecret('groq', readState()?.state?.editorSettings?.groqApiKey, () => {
      const saved = readState()
      if (!saved?.state?.editorSettings?.groqApiKey) return
      delete saved.state.editorSettings.groqApiKey
      localStorage.setItem('aeres-ide-state', JSON.stringify(saved))
    })
  } catch (e) {
    // No password store (some Linux systems): keep working, but only until the app closes
    secretStoreWorks = false
    secretCache.login ||= localStorage.getItem('aeres-token') || ''
    secretCache.git ||= localStorage.getItem('aeres-git-auth') || ''
    secretCache.groq ||= readState()?.state?.editorSettings?.groqApiKey || ''
    console.warn('[secrets] The system password store is not available:', e)
  }
}
await loadSecrets()

// Which AI to use. The store sends its setting here at start and after every change.
let aiChoice = null
const readAiKeys = () => {
  try { return { ...JSON.parse(secretCache.ai || '{}'), groq: secretCache.groq } } catch { return { groq: secretCache.groq } }
}
const currentAiHeaders = () => aiHeaders(aiChoice, readAiKeys())
// The key goes only with calls that need it
const isAiCall = (endpoint) => /^\/api\/(ai|rag|analyze|catalyst|git\/generate-commit)/.test(endpoint)

function reportRateLimit(message) {
  if (/\b429\b|rate.?limit/i.test(message || '')) window.dispatchEvent(new CustomEvent('aeres:rate-limit-hit'))
}

let agentAbort = null

/**
 * Proxy fetch to the Python backend sidecar via its dynamic port.
 */
let watchedPath = null

async function fetchProxy(endpoint, method = 'GET', body = null, retries = 5, headers = {}, signal = undefined) {
  try {
    let port = 8008;
    try {
      port = await invoke('get_backend_port')
    } catch (e) {
      console.warn('Tauri invoke failed, using default port 8008');
    }
    const url = `http://127.0.0.1:${port}${endpoint}`
    const opts = { method, headers: { 'Content-Type': 'application/json', ...headers }, signal }

    if (body) opts.body = JSON.stringify(body)
    
    let res;
    try {
      res = await fetch(url, opts)
    } catch (err) {
      // If it's a network error (e.g. Failed to fetch) and we have retries left, wait and retry.
      // This handles the PyInstaller onefile startup delay where the sidecar takes 5-15s to extract and run.
      if (retries > 0 && !signal?.aborted && err.message && err.message.includes('Failed to fetch')) {
        console.warn(`[fetchProxy] Backend not ready yet, retrying in 3s... (${retries} retries left)`);
        await new Promise(resolve => setTimeout(resolve, 3000));
        return await fetchProxy(endpoint, method, body, retries - 1, headers, signal);
      }
      throw err;
    }
    
    const text = await res.text()
    let data
    try {
      data = JSON.parse(text)
    } catch {
      if (!res.ok) throw new Error(text.slice(0, 300) || res.statusText || `HTTP ${res.status}`)
      return text
    }

    if (!res.ok) {
      const message = data.detail || data.error || data.message || `HTTP ${res.status} ${res.statusText}`
      if (!endpoint.endsWith('/autocomplete')) reportRateLimit(res.status === 429 ? '429' : String(message))
      throw new Error(message)
    }
    return data
  } catch (e) {
    console.error('[fetchProxy] Error:', e)
    throw e
  }
}

// The project's own git settings can start programs (filters, hooks...). The backend allows
// them only for a folder the user trusts.
const gitProxy = (rootPath, endpoint, method, body) =>
  fetchProxy(endpoint, method, body, 5, isTrusted(rootPath) ? { 'X-Aeres-Trusted': '1' } : {})

// ── Agent edit application (write_file / edit_file / multi_edit_file) ──

function resolveAgentPath(filePath, rootPath) {
  if (!filePath) return ''
  // Absolute: Windows drive (C:\ or C:/), UNC (\\server) or POSIX (/)
  if (/^[a-zA-Z]:[\\/]/.test(filePath) || /^[\\/]/.test(filePath)) return filePath
  if (!rootPath) return filePath
  const sep = rootPath.includes('\\') ? '\\' : '/'
  return rootPath.replace(/[\\/]+$/, '') + sep + filePath.replace(/^\.[\\/]/, '').replace(/[\\/]/g, sep)
}

// Replace `find` with `replace` only if `find` occurs exactly once, so an
// ambiguous match can never edit the wrong spot. Uses slicing, not
// String.replace, so `$&`/`$1` in code is inserted literally.
function replaceExactlyOnce(content, find, replace, label) {
  if (!find) throw new Error(`${label}: empty "find" text`)
  const first = content.indexOf(find)
  if (first === -1) throw new Error(`${label}: "find" text not found in file`)
  if (content.indexOf(find, first + 1) !== -1) {
    throw new Error(`${label}: "find" text matches more than once; include more surrounding lines`)
  }
  return content.slice(0, first) + replace + content.slice(first + find.length)
}

async function applyAgentEdit({ tool, args = {}, rootPath = '' }) {
  try {
    const path = resolveAgentPath(args.file_path, rootPath)
    if (!path) return { success: false, error: 'No file_path provided' }

    if (tool === 'write_file') {
      const sepIdx = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
      if (sepIdx > 0) await invoke('create_folder', { path: path.slice(0, sepIdx) })
      await invoke('write_file', { path, data: args.content ?? '' })
      return { success: true, path }
    }

    if (tool !== 'edit_file' && tool !== 'multi_edit_file') {
      return { success: false, error: `Unsupported edit tool: ${tool}` }
    }

    const original = await invoke('read_file', { path })
    // The agent reads files through Python, which turns CRLF into LF, so its
    // find/replace text uses LF. Work in LF and restore CRLF when writing.
    const crlf = original.includes('\r\n')
    const toLF = (s) => String(s ?? '').replace(/\r\n/g, '\n')
    let content = toLF(original)

    const edits = tool === 'edit_file'
      ? [{ find: args.find, replace: args.replace }]
      : (Array.isArray(args.edits) ? args.edits : [])
    if (!edits.length) return { success: false, error: 'No edits provided' }

    // Apply every edit in memory first; write only if all succeed (no half-applied edits)
    edits.forEach((ed, i) => {
      content = replaceExactlyOnce(content, toLF(ed.find), toLF(ed.replace), edits.length > 1 ? `Edit ${i + 1}` : 'Edit')
    })

    await invoke('write_file', { path, data: crlf ? content.replace(/\n/g, '\r\n') : content })
    return { success: true, path }
  } catch (e) {
    return { success: false, error: e?.message || String(e) }
  }
}

window.electron = {
  ai: {
    choose: (choice) => { aiChoice = choice },
    getKey: (provider) => readAiKeys()[provider] || '',
    setKey: (provider, key) => (provider === 'groq'
      ? window.electron.secrets.set('groq', key)
      : window.electron.secrets.set('ai', JSON.stringify({ ...readAiKeys(), groq: undefined, [provider]: key || undefined }))),
    models: () => fetchProxy('/api/ai/models'),
    test: () => fetchProxy('/api/ai/test'),
  },

  // AI usage per model for the signed-in profile (graphs and limit warnings)
  usage: {
    get: (days = 30) => fetchProxy(`/api/usage?days=${encodeURIComponent(days)}`),
    state: () => fetchProxy('/api/usage/state'),
    setLimit: ({ provider, model, daily_tokens = null, daily_requests = null }) =>
      fetchProxy('/api/usage/limits', 'PUT', { provider, model, daily_tokens, daily_requests }),
    clear: () => fetchProxy('/api/usage', 'DELETE'),
  },

  secrets: {
    get: (name) => secretCache[name] || '',
    set: (name, value) => setSecret(name, value).catch((e) => console.error('[secrets] Could not save:', e)),
    works: () => secretStoreWorks,
  },

  isMac: _isMac,
  platform: _platform === 'windows' ? 'win32' : _platform,

  // Auth
  auth: {
    onDeepLink: (cb) => {
      import('@tauri-apps/plugin-deep-link').then(({ onOpenUrl, getCurrent }) => {
        getCurrent().then((urls) => {
          if (urls && urls.length) {
            urls.forEach(url => cb(url))
          }
        }).catch(e => console.error('[auth.onDeepLink] getCurrent error:', e))
        onOpenUrl((urls) => {
          urls.forEach(url => cb(url))
        })
      }).catch(e => console.error('[auth.onDeepLink] Error:', e))

      // Also fallback manual event emitted by single-instance on Windows
      import('@tauri-apps/api/event').then(({ listen }) => {
        listen('deep-link-received', (event) => {
          if (event.payload) cb(event.payload)
        })
      }).catch(e => console.error('[auth.onDeepLink] Event error:', e))
    },
    getStatus: async () => {
      try {
        const token = secretCache.login
        const email = localStorage.getItem('aeres-email')
        if (token && email) {
          return { authenticated: true, email }
        }
      } catch (e) {
        console.error('[auth.getStatus] Error:', e)
      }
      return { authenticated: false, email: null }
    },
    saveToken: async (token, email) => {
      await window.electron.secrets.set('login', token)
      localStorage.setItem('aeres-email', email)
    },
    logout: async () => {
      await window.electron.secrets.set('login', '')
      localStorage.removeItem('aeres-email')
    },
    // Remembers for 15 minutes that a login was started here (a reload must not lose it)
    startLogin: () => localStorage.setItem('aeres-login-started', String(Date.now())),
    takeLoginRequest: () => {
      const started = Number(localStorage.getItem('aeres-login-started'))
      localStorage.removeItem('aeres-login-started')
      return Date.now() - started < 15 * 60 * 1000
    },
    openBrowser: async (source) => {
      window.electron.auth.startLogin()
      // Open the web-frontend auth page in the user's default browser
      try {
        const { open } = await import('@tauri-apps/plugin-shell')
        const webUrl = `https://aeres-ide-web-frontend.vercel.app/auth?source=${source || 'ide'}`
        await open(webUrl)
      } catch (e) {
        console.error('[auth.openBrowser] Failed:', e)
        // Fallback: open via window.open (won't work in Tauri webview but worth trying)
        window.open(`https://aeres-ide-web-frontend.vercel.app/auth?source=${source || 'ide'}`, '_blank')
      }
    },
    openExternal: async (url) => {
      try {
        const { open } = await import('@tauri-apps/plugin-shell')
        await open(url)
      } catch (e) {
        window.open(url, '_blank')
      }
    }
  },

  // Sidecar (Python backend)
  sidecar: {
    wsUrl: (backendUrl, path) =>
      `${backendUrl.replace(/^http/, 'ws')}${path}${sessionToken ? `?token=${encodeURIComponent(sessionToken)}` : ''}`,
    getPort: async () => {
      try {
        return await invoke('get_backend_port')
      } catch (e) {
        return null
      }
    }
  },

  // Window Management
  window: {
    minimize: async () => {
      try {
        await getCurrentWindow().minimize()
      } catch (e) {
        console.error('[window.minimize] Error:', e)
      }
    },
    maximize: async () => {
      try {
        const win = getCurrentWindow()
        if (await win.isMaximized()) {
          await win.unmaximize()
        } else {
          await win.maximize()
        }
      } catch (e) {
        console.error('[window.maximize] Error:', e)
      }
    },
    close: async () => {
      try {
        await getCurrentWindow().close()
      } catch (e) {
        console.error('[window.close] Error:', e)
      }
    },
    onCloseRequested: (canClose) => {
      let asking = false
      const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
        if (asking) return event.preventDefault() // X was pressed again while a question is open
        asking = true
        try {
          if (!(await canClose())) event.preventDefault()
        } finally {
          asking = false
        }
      })
      return () => { unlisten.then((off) => off()) }
    },
    // Like VS Code: every level is 20% larger
    setZoom: async (level) => {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview')
      await getCurrentWebview().setZoom(1.2 ** Math.max(-5, Math.min(5, level || 0)))
    },
    toggleFullScreen: async () => {
      try {
        const win = getCurrentWindow()
        const isFullscreen = await win.isFullscreen()
        await win.setFullscreen(!isFullscreen)
      } catch (e) {}
    },
    toggleDevTools: () => {
      // Tauri doesn't have a runtime devtools toggle — use browser F12
    },
    newWindow: async () => {
      try {
        await invoke('new_window')
      } catch (e) {
        console.error('[window.newWindow] Error:', e)
      }
    }
  },

  // File System
  fs: {
    readFile: async (path) => {
      try {
        return await invoke('read_file', { path })
      } catch (e) {
        console.error('[fs.readFile] Error:', e)
        throw e
      }
    },
    writeFile: async (path, data) => {
      try {
        await invoke('write_file', { path, data })
        return true
      } catch (e) {
        console.error('[fs.writeFile] Error:', e)
        throw e
      }
    },
    createFolder: async (path) => {
      try {
        await invoke('create_folder', { path })
        return true
      } catch (e) {
        console.error('[fs.createFolder] Error:', e)
        throw e
      }
    },
    rename: async (oldPath, newPath) => {
      try {
        await invoke('rename_path', { oldPath, newPath })
        return true
      } catch (e) {
        console.error('[fs.rename] Error:', e)
        throw e
      }
    },
    /** Moves to the Recycle Bin. Throws when that is not possible. */
    delete: (path, permanent = false) => invoke('delete_path', { path, permanent }),
    copy: (from, to) => invoke('copy_path', { from, to }),
    exists: async (path) => {
      try {
        return await invoke('path_exists', { path })
      } catch (e) {
        return false
      }
    },
    getTree: async (path) => {
      try {
        return await invoke('get_tree', { path })
      } catch (e) {
        console.error('[fs.getTree] Error:', e)
        return []
      }
    },
    openFolder: async () => {
      try {
        return await dialogOpen({ directory: true })
      } catch (e) {
        console.error('[fs.openFolder] Error:', e)
        return null
      }
    },
    openFile: () => dialogOpen({ multiple: false, directory: false }),
    saveDialog: (defaultPath) => dialogSave({ defaultPath }),
    openExternal: async (url) => {
      try {
        const { open } = await import('@tauri-apps/plugin-shell')
        await open(url)
      } catch (e) {
        console.error('[fs.openExternal] Error:', e)
      }
    },
    reveal: (path) => invoke('open_path', { path, reveal: true }),
    openWithDefault: (path) => invoke('open_path', { path, reveal: false }),
    searchInProject: async (opts) => {
      try {
        return await invoke('search_in_project', {
          path: opts.rootPath,
          query: opts.query,
          matchCase: !!opts.matchCase,
          useRegex: !!opts.useRegex
        }) // { results, truncated }
      } catch (e) {
        console.error('[fs.searchInProject] Error:', e)
        return { results: [], error: String(e?.message || e) }
      }
    },
    // Every window gets the event, with the folder that changed
    onChanged: (cb) => {
      const unlistenPromise = import('@tauri-apps/api/event').then(({ listen }) =>
        listen('tauri://file-changed', (event) => { if (!watchedPath || event.payload === watchedPath) cb() }))
      return () => { unlistenPromise.then(u => u && u()) }
    },
    watchProject: async (path) => {
      try {
        watchedPath = path
        await invoke('watch_project', { path })
      } catch (e) {
        console.error('[fs.watchProject] Error:', e)
      }
    }
  },

  // Terminal (PTY)
  terminal: {
    create: async (opts) => {
      try {
        return await invoke('create_terminal', { cwd: opts?.cwd || null, shell: opts?.shell || null, python: opts?.env?.path || null, profile: opts?.profile || null })
      } catch (e) {
        console.error('[terminal.create] Error:', e)
        throw e
      }
    },
    write: async (id, data) => {
      try {
        await invoke('write_terminal', { id, data })
      } catch (e) {
        console.error('[terminal.write] Error:', e)
      }
    },
    resize: async (id, rows, cols) => {
      try {
        await invoke('resize_terminal', { id, rows: rows || 24, cols: cols || 80 })
      } catch (e) {
        console.error('[terminal.resize] Error:', e)
      }
    },
    kill: async (id) => {
      try {
        await invoke('kill_terminal', { id })
      } catch (e) {
        console.error('[terminal.kill] Error:', e)
      }
    },
    /** Shows everything the terminal printed, from its start. `onExit` gets the exit code. */
    attach: (id, onData, onExit) => {
      let stopped = false
      let shown = null // how much of the output is on the screen; null until the history is there
      const early = []
      const show = ({ data, end }) => {
        if (shown === null) return early.push({ data, end })
        if (end > shown) { shown = end; onData(data) }
      }
      const ready = import('@tauri-apps/api/event').then(({ listen }) => Promise.all([
        listen(`terminal:data:${id}`, (event) => show(event.payload)),
        listen(`terminal:exit:${id}`, (event) => onExit(event.payload.code)),
      ]))
      ready.then(() => invoke('attach_terminal', { id })).then((history) => {
        if (stopped || !history) return
        shown = history.end
        onData(history.data)
        early.forEach(show)
        if (history.exitCode !== null) onExit(history.exitCode)
      }).catch((e) => console.warn('[terminal.attach]', e))
      return () => {
        stopped = true
        ready.then((offs) => offs.forEach((off) => off?.()))
      }
    },
    /** The terminals this computer has: [{ id, name, shell, args, kind, available }]. Looked for once. */
    profiles: () => {
      terminalProfiles ||= invoke('list_terminal_profiles').catch((e) => {
        console.warn('[terminal.profiles]', e)
        terminalProfiles = null // try again next time
        return _platform === 'windows'
          ? [{ id: 'powershell', name: 'PowerShell', kind: 'windows', available: true }, { id: 'cmd', name: 'Command Prompt', kind: 'windows', available: true }]
          : [{ id: 'bash', name: 'bash', kind: 'unix', available: true }]
      })
      return terminalProfiles
    },
    getAvailableShells: async () => {
      if (_platform === 'windows') {
        return [
          { name: 'powershell', path: 'powershell.exe' },
          { name: 'cmd', path: 'cmd.exe' }
        ]
      }
      return [
        { name: 'bash', path: '/bin/bash' },
        { name: 'zsh', path: '/bin/zsh' }
      ]
    }
  },

  analyze: {
    contractGenerate: async (opts) => await fetchProxy('/api/contracts/generate', 'POST', opts),
    contractSummary: async (path) => await fetchProxy(`/api/contracts/summary?file_path=${encodeURIComponent(path)}`, 'GET'),
    importGraph: async (rootPath) => await fetchProxy('/api/analyze/imports', 'POST', { root_path: rootPath }),
    healthScan: async (opts) => await fetchProxy('/api/analyze/health', 'POST', opts),
    callGraph: async (filePath, rootPath) => await fetchProxy(`/api/analyze/call_graph?file_path=${encodeURIComponent(filePath)}&root_path=${encodeURIComponent(rootPath)}`, 'GET'),
    autocomplete: async (opts) => await fetchProxy('/api/rag/autocomplete', 'POST', opts),
    modernize: async (code, path, onData, depName) => {
      try {
        let port = 8008;
        try { port = await invoke('get_backend_port') } catch(e) {}
        const url = `http://127.0.0.1:${port}/api/analyze/modernize`
        
        const headers = { 'Content-Type': 'application/json' }

        const payload = { content: code, path: path }
        if (depName) payload.dep_name = depName

        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        })
        if (!res.ok) {
           const errText = await res.text()
           if (onData) onData({ type: 'error', message: `Server error ${res.status}: ${errText.substring(0, 50)}` })
           return
        }
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() // Keep the last incomplete chunk in the buffer
          for (let line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const data = JSON.parse(line.substring(6))
                if (onData) onData(data)
              } catch (e) {}
            }
          }
        }
      } catch (e) {
        console.error('Modernize stream error:', e)
        if (onData) onData({ type: 'error', message: `Lost the connection to the AI: ${e.message}` })
      }
    }
  },

  // Radar
  radar: {
    scan: async (opts) => await fetchProxy('/api/deps/scan', 'POST', opts),
    getNotes: async (opts) => await fetchProxy('/api/deps/notes', 'POST', opts),
    fingerprint: async (rootPath) => await fetchProxy('/api/deps/fingerprint', 'POST', { root_path: rootPath }),
    docsScan: async () => await fetchProxy('/api/deps/docs-scan', 'GET'),
    startDocsScan: async () => await fetchProxy('/api/deps/docs-scan', 'POST', {})
  },

  // Sessions (Tauri local storage)
  sessions: {
    list: async () => {
      try {
        const { readDir: rd, readTextFile: rf, BaseDirectory } = await import('@tauri-apps/plugin-fs')
        const entries = await rd('.aeres/sessions', { baseDir: BaseDirectory.AppLocalData })
        const jsonFiles = entries.filter(e => e.name?.endsWith('.json'))
        const sessions = []
        for (const e of jsonFiles) {
          const id = e.name.replace('.json', '')
          try {
            const dataStr = await rf(`.aeres/sessions/${e.name}`, { baseDir: BaseDirectory.AppLocalData })
            const data = JSON.parse(dataStr)
            sessions.push({
              id,
              name: id,
              rootPath: data.rootPath,
              savedAt: data.savedAt || 0
            })
          } catch(err) {
            sessions.push({ id, name: id, savedAt: 0 })
          }
        }
        return sessions.sort((a, b) => b.savedAt - a.savedAt)
      } catch (e) { return [] }
    },
    save: async (name, state) => {
      try {
        const { writeTextFile: wf, mkdir: mk, BaseDirectory } = await import('@tauri-apps/plugin-fs')
        await mk('.aeres/sessions', { baseDir: BaseDirectory.AppLocalData, recursive: true })
        // The name becomes a file name
        const id = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+|\.+$/g, '_').slice(0, 100)
        if (!id) return { error: 'Enter a name' }
        await wf(`.aeres/sessions/${id}.json`, JSON.stringify({ ...state, name, savedAt: Date.now() }), { baseDir: BaseDirectory.AppLocalData })
        return { id }
      } catch (e) {
        console.error('[sessions.save] Error:', e)
        return { error: e?.message || String(e) }
      }
    },
    load: async (id) => {
      try {
        const { readTextFile: rf, BaseDirectory } = await import('@tauri-apps/plugin-fs')
        const data = await rf(`.aeres/sessions/${id}.json`, { baseDir: BaseDirectory.AppLocalData })
        return JSON.parse(data)
      } catch (e) { return null }
    },
    delete: async (id) => {
      try {
        const { remove: rm, BaseDirectory } = await import('@tauri-apps/plugin-fs')
        await rm(`.aeres/sessions/${id}.json`, { baseDir: BaseDirectory.AppLocalData })
      } catch (e) {}
    }
  },

  // Environment
  env: {
    scan: async (rootPath) => await fetchProxy('/api/env/scan', 'POST', { root_path: rootPath })
  },

  // Git (Python backend proxy)
  git: {
    causalChain: async (opts) => await fetchProxy('/api/git/causal-chain', 'POST', opts),
    blameLine: async (rootPath, file, line) => await gitProxy(rootPath, `/api/git/blame?path=${encodeURIComponent(rootPath)}&file=${encodeURIComponent(file)}&line=${line}`, 'GET').then(res => res.blame),
    diff: async (rootPath, file, staged) => await gitProxy(rootPath, `/api/git/diff?path=${encodeURIComponent(rootPath)}&file=${encodeURIComponent(file || '')}&staged=${!!staged}`, 'GET').then(res => res.diff || ''),
    generateCommit: async (diff) => await fetchProxy('/api/git/generate-commit', 'POST', { diff }).then(res => res.message || ''),
    branches: async (rootPath) => await gitProxy(rootPath, `/api/git/branches?path=${encodeURIComponent(rootPath)}`, 'GET'),
    log: async (rootPath, n) => await gitProxy(rootPath, `/api/git/log?path=${encodeURIComponent(rootPath)}&n=${n || 30}`, 'GET').then(res => res.log || []),
    graph: async (rootPath, n, all) => await gitProxy(rootPath, `/api/git/graph?path=${encodeURIComponent(rootPath)}&n=${n}&all=${!!all}`, 'GET'),
    commitFiles: async (rootPath, commit) => await gitProxy(rootPath, `/api/git/commit-files?path=${encodeURIComponent(rootPath)}&commit=${commit}`, 'GET').then(res => res.files),
    init: async (rootPath) => await gitProxy(rootPath, '/api/git/init', 'POST', { path: rootPath }),
    status: async (rootPath) => await gitProxy(rootPath, `/api/git/status?path=${encodeURIComponent(rootPath)}`, 'GET'),
    createBranch: async (rootPath, name, checkout) => await gitProxy(rootPath, '/api/git/create_branch', 'POST', { path: rootPath, name, checkout }),
    switchBranch: async (rootPath, name) => await gitProxy(rootPath, '/api/git/switch_branch', 'POST', { path: rootPath, name }),
    push: async (rootPath, force, auth) => await gitProxy(rootPath, '/api/git/push', 'POST', { path: rootPath, force: !!force, ...(auth || {}) }),
    pull: async (rootPath, auth) => await gitProxy(rootPath, '/api/git/pull', 'POST', { path: rootPath, ...(auth || {}) }),
    fetch: async (rootPath, auth) => await gitProxy(rootPath, '/api/git/fetch', 'POST', { path: rootPath, ...(auth || {}) }),
    stage: async (rootPath, files) => await gitProxy(rootPath, '/api/git/stage', 'POST', { path: rootPath, files }),
    unstage: async (rootPath, files) => await gitProxy(rootPath, '/api/git/unstage', 'POST', { path: rootPath, files }),
    commit: async (rootPath, message, amend) => await gitProxy(rootPath, '/api/git/commit', 'POST', { path: rootPath, message, amend: !!amend }),
    uploadCheck: async (rootPath) => await gitProxy(rootPath, `/api/git/upload_check?path=${encodeURIComponent(rootPath)}`, 'GET'),
    addIgnores: async (rootPath) => await gitProxy(rootPath, '/api/git/add_ignores', 'POST', { path: rootPath }),
    stash: async (rootPath) => await gitProxy(rootPath, '/api/git/stash', 'POST', { path: rootPath }),
    stashPop: async (rootPath) => await gitProxy(rootPath, '/api/git/stash_pop', 'POST', { path: rootPath }),
    discardFile: async (rootPath, file) => await gitProxy(rootPath, '/api/git/discard', 'POST', { path: rootPath, file }),
    resolve: async (rootPath, file, side) => await gitProxy(rootPath, '/api/git/resolve', 'POST', { path: rootPath, file, side }),
    mergeAbort: async (rootPath) => await gitProxy(rootPath, '/api/git/merge_abort', 'POST', { path: rootPath }),
    setConfig: async (rootPath, name, email) => await gitProxy(rootPath, '/api/git/config', 'POST', { path: rootPath, name, email }),
    addRemote: async (rootPath, url) => await gitProxy(rootPath, '/api/git/add_remote', 'POST', { path: rootPath, url })
  },

  // Contract Observer
  contract: {
    getSummary: async (path) => await fetchProxy(`/api/contracts/summary?file_path=${encodeURIComponent(path)}`, 'GET'),
    onSuggestion: (cb) => () => {},
    generate: async (opts) => await fetchProxy('/api/contracts/generate', 'POST', opts)
  },

  // RAG / AI Agent
  rag: {
    applyAgentEdit,
    resolvePath: resolveAgentPath,
    agentEdit: async (opts) => await fetchProxy('/api/rag/agent-edit', 'POST', opts),
    // `signal` stops the answer (Interrupt, Clear)
    query: async (question, context, { rootPath, history, images, signal, answerStyle } = {}) =>
      await fetchProxy('/api/rag/query', 'POST', { question, context, root_path: rootPath || null, history: history || [], images: images || [], answer_style: answerStyle || 'organised' }, 5, {}, signal),
    autocomplete: async ({ filePath, ...opts }) => await fetchProxy('/api/rag/autocomplete', 'POST', { ...opts, file_path: filePath || '' }),
    interrupt: () => agentAbort?.abort(),
    onAgentStep: (cb) => {
      window.__aeresRagStreamCb = cb
      return () => { window.__aeresRagStreamCb = null }
    },
    agentStream: async ({ filePath, rootPath, ...opts }) => {
      agentAbort?.abort()
      const abort = new AbortController()
      agentAbort = abort
      const emit = (step) => {
        if (agentAbort !== abort) return
        if (step.type === 'error') reportRateLimit(step.content)
        window.__aeresRagStreamCb?.(step)
      }
      try {
        let port = 8000;
        try { port = await invoke('get_backend_port') } catch(e) {}
        const url = `http://127.0.0.1:${port}/api/rag/agent-stream`
        
        const headers = { 'Content-Type': 'application/json' }

        const res = await fetch(url, {
          method: 'POST',
          headers,
          signal: abort.signal,
          body: JSON.stringify({ ...opts, file_path: filePath || '', root_path: rootPath || '' })
        })
        
        if (!res.ok) {
           const errText = await res.text();
           throw new Error(`HTTP ${res.status}: ${errText}`);
        }
        
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() // Keep the last incomplete chunk in the buffer
          for (let line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const data = JSON.parse(line.substring(6))
                emit(data)
              } catch (e) {}
            }
          }
        }
      } catch (e) {
        if (!abort.signal.aborted) {
          console.error('Agent stream error:', e)
          emit({ type: 'error', content: `Lost the connection to the agent: ${e.message}` })
        }
      } finally {
        if (agentAbort === abort) {
          agentAbort = null
          // The chat waits for this. A second "done" changes nothing.
          emit({ type: 'done' })
        }
      }
    }
  },

  // Debug
  debug: {
    onOutput: (cb) => {
      let unlistenPromise = import('@tauri-apps/api/event').then(({ listen }) => {
        return listen('debug:output', (event) => cb(event.payload))
      })
      return () => {
        unlistenPromise.then(u => u && u())
      }
    },
    onTerminated: (cb) => {
      let unlistenPromise = import('@tauri-apps/api/event').then(({ listen }) => {
        return listen('debug:terminated', (event) => cb(event.payload))
      })
      return () => {
        unlistenPromise.then(u => u && u())
      }
    },
    launch: async (opts) => {
      const filePath = typeof opts === 'string' ? opts : opts.filePath
      const cwd = typeof opts === 'object' ? opts.cwd : undefined
      return await invoke('debug_launch', { filePath, cwd })
    },
    stop: async (session) => await invoke('debug_stop', { sessionId: session?.session || session }),
    evaluate: async (session, code) => await invoke('debug_evaluate', { sessionId: session?.session || session, code })
  },

  // Temporal
  temporal: {
    getFile: async (path) => await fetchProxy(`/api/perf/temporal_file?file_path=${encodeURIComponent(path)}`, 'GET'),
    onUpdate: (filePath, cb) => {
      // Poll the temporal endpoint for live updates
      let active = true
      let lastData = null
      
      const poll = async () => {
        if (!active) return
        try {
          const res = await window.electron.temporal.getFile(filePath)
          const jsonStr = JSON.stringify(res)
          if (jsonStr !== lastData) {
            lastData = jsonStr
            cb(res)
          }
        } catch (e) {}
        if (active) setTimeout(poll, 2000)
      }
      
      poll()
      
      return () => { active = false }
    }
  },

  // LSP
  extensions: {
    marketplace: async () => await fetchProxy('/api/extensions/marketplace', 'GET'),
    installed: async (rootPath) => await fetchProxy('/api/extensions/installed', 'POST', { rootPath }),
    install: async (id, rootPath) => await fetchProxy('/api/extensions/install', 'POST', { id, rootPath }),
    uninstall: async (id, rootPath) => await fetchProxy('/api/extensions/uninstall', 'POST', { id, rootPath }),
    loadLocal: async (sourcePath, rootPath) => await fetchProxy('/api/extensions/load_local', 'POST', { sourcePath, rootPath })
  },

  lsp: {
    start: async () => {},
    notify: async () => {},
    request: async () => ({}),
    onDiagnostics: (cb) => {
      // In Tauri we can manually check diagnostics via the Python backend
      window.__aeresLspDiagCb = cb
      return () => { window.__aeresLspDiagCb = null }
    },
    checkDiagnostics: async (filePath) => {
      try {
        const res = await invoke('check_diagnostics', { filePath })
        if (res && res.diagnostics && window.__aeresLspDiagCb) {
          // Send in the format App.jsx expects: { uri, diagnostics }
          window.__aeresLspDiagCb({ uri: filePath, diagnostics: res.diagnostics })
        }
        return res
      } catch (e) {
        console.error('[lsp.checkDiagnostics] Error:', e)
        return { diagnostics: [] }
      }
    }
  }
}

// Global handler for the IDE to trigger diagnostic checks when files are saved or opened
window.electron.lsp = window.electron.lsp || {}
