/** Completion, hover and go to definition. The backend answers with Jedi (Python) or a language server. */
import { useStore } from '../store.js'
import { baseName, samePath } from './paths.js'
import { isTrusted } from './trust.js'

const COMPLETION = ['javascript', 'python', 'typescript', 'go', 'rust', 'c', 'cpp']
// Monaco already has its own hover and definitions for JavaScript and TypeScript
const NAVIGATION = ['python', 'go', 'rust', 'c', 'cpp']
const TIMEOUT = 5000 // the first Python lookup loads the standard library

let socket = null
let lastId = 0
const waiting = new Map()

function connect() {
  if (socket && socket.readyState <= WebSocket.OPEN) return socket
  const backendUrl = useStore.getState().backendUrl || 'http://127.0.0.1:8008'
  socket = new WebSocket(window.electron.sidecar.wsUrl(backendUrl, '/api/lsp/ws'))
  socket.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    waiting.get(msg.id)?.(msg)
  }
  return socket
}

/** Ask the backend about a position. Returns null when there is no answer. */
function ask(type, model, position) {
  const store = useStore.getState()
  const tab = store.tabs.find((t) => t.id === store.activeTabId)
  if (!tab || !window.electron || !isTrusted()) return null
  return new Promise((resolve) => {
    const id = ++lastId
    const finish = (msg) => { clearTimeout(timer); waiting.delete(id); resolve(msg) }
    const timer = setTimeout(() => finish(null), TIMEOUT)
    waiting.set(id, finish)
    const message = JSON.stringify({
      type, id, path: tab.path, root: store.rootPath || '', content: model.getValue(),
      line: position.lineNumber, column: position.column,
    })
    const ws = connect()
    if (ws.readyState === WebSocket.OPEN) ws.send(message)
    else ws.addEventListener('open', () => ws.send(message), { once: true })
  })
}

/** Register everything once per editor. Returns the disposables. */
export function registerLanguageFeatures(monaco) {
  return [
    monaco.languages.registerCompletionItemProvider(COMPLETION, {
      triggerCharacters: ['.'],
      provideCompletionItems: async (model, position) => {
        const res = await ask('completion', model, position)
        const word = model.getWordUntilPosition(position)
        const range = {
          startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
          startColumn: word.startColumn, endColumn: word.endColumn,
        }
        return {
          suggestions: (res?.completions || []).map((c) => ({
            label: c.label, insertText: c.insertText, detail: c.detail, range,
            kind: monaco.languages.CompletionItemKind[{ function: 'Function', class: 'Class', module: 'Module', keyword: 'Keyword' }[c.kind] || 'Variable'],
          })),
        }
      },
    }),
    monaco.languages.registerHoverProvider(NAVIGATION, {
      provideHover: async (model, position) => {
        const res = await ask('hover', model, position)
        return res?.hover ? { contents: [{ value: res.hover }] } : null
      },
    }),
    monaco.languages.registerDefinitionProvider(NAVIGATION, {
      provideDefinition: async (model, position) => {
        const res = await ask('definition', model, position)
        const store = useStore.getState()
        const current = store.tabs.find((t) => t.id === store.activeTabId)
        return (res?.locations || []).map((l) => ({
          uri: samePath(l.path, current?.path) ? model.uri : monaco.Uri.file(l.path),
          range: { startLineNumber: l.line, endLineNumber: l.line, startColumn: l.column, endColumn: l.column },
        }))
      },
    }),
    // A definition in another file opens as a tab
    monaco.editor.registerEditorOpener({
      openCodeEditor: (source, resource, target) => {
        if (resource.scheme !== 'file') return false
        const path = resource.fsPath
        useStore.getState().openTab({ path, name: baseName(path), line: target?.startLineNumber || target?.lineNumber || 1 })
        return true
      },
    }),
  ]
}
