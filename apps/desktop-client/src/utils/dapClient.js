/** Python debugger client: talks to debugpy through the backend and keeps the store up to date. */
import { useStore } from '../store.js'
import { tabReadyToRun } from './fileActions.js'
import { baseName } from './paths.js'

let ws = null
let seq = 0
let pending = new Map()
let threadId = null
let frameId = null
let ready = false // breakpoints may be sent
let stopWatching = null
const listeners = new Set()

export function onDebugOutput(callback) {
  listeners.add(callback)
  return () => listeners.delete(callback)
}

const print = (type, text) => listeners.forEach((callback) => callback({ type, text }))

function request(command, args = {}) {
  return new Promise((resolve, reject) => {
    if (ws?.readyState !== WebSocket.OPEN) return reject(new Error('No debug session is running'))
    seq += 1
    pending.set(seq, { resolve, reject })
    ws.send(JSON.stringify({ seq, type: 'request', command, arguments: args }))
  })
}

const sendBreakpoints = (path, breakpoints) =>
  request('setBreakpoints', {
    source: { path },
    breakpoints: breakpoints.filter((b) => b.enabled !== false).map((b) => ({ line: b.line, ...(b.condition ? { condition: b.condition } : {}) })),
  })

async function configure() {
  ready = true
  for (const [path, breakpoints] of Object.entries(useStore.getState().breakpoints)) {
    if (breakpoints.length && path.toLowerCase().endsWith('.py')) await sendBreakpoints(path, breakpoints)
  }
  await request('configurationDone')
}

async function showPausedState(body) {
  const store = useStore.getState()
  threadId = body.threadId
  store.setDebugState('paused')
  const { stackFrames } = await request('stackTrace', { threadId, levels: 50 })
  store.setCallStack(stackFrames.map((f) => ({ id: f.id, name: f.name, file: f.source?.path || '', line: f.line })))
  const top = stackFrames[0]
  if (!top) return
  frameId = top.id
  print('system', `Paused at ${top.source?.path ? baseName(top.source.path) : top.name}:${top.line} (${body.reason})`)
  if (top.source?.path) store.openTab({ path: top.source.path, line: top.line })
  const { scopes } = await request('scopes', { frameId })
  const locals = scopes.find((s) => /local/i.test(s.name)) || scopes[0]
  if (!locals) return
  const { variables } = await request('variables', { variablesReference: locals.variablesReference })
  store.setVariables({ locals: variables.map((v) => ({ name: v.name, value: v.value, type: v.type })), watch: [] })
}

function clearPausedState() {
  frameId = null
  const store = useStore.getState()
  store.setCallStack([])
  store.setVariables({ locals: [], watch: [] })
}

function handleMessage(msg) {
  if (msg.type === 'response') {
    const waiting = pending.get(msg.request_seq)
    pending.delete(msg.request_seq)
    if (msg.success) waiting?.resolve(msg.body || {})
    else waiting?.reject(new Error(msg.message || `${msg.command} failed`))
    return
  }
  const report = (err) => print('stderr', err.message)
  switch (msg.event) {
    case 'output':
      if (msg.body?.category !== 'telemetry') print(msg.body.category === 'stderr' ? 'stderr' : 'stdout', msg.body.output)
      break
    case 'dap_connected':
      request('initialize', { adapterID: 'aeres', clientID: 'aeres', pathFormat: 'path', linesStartAt1: true, columnsStartAt1: true })
        // The answer to "attach" only comes after configurationDone, so do not wait for it here
        .then(() => request('attach', { name: 'Aeres', type: 'python', request: 'attach', justMyCode: true }))
        .catch(report)
      break
    case 'initialized':
      configure().catch(report)
      break
    case 'stopped':
      showPausedState(msg.body).catch(report)
      break
    case 'continued':
      useStore.getState().setDebugState('running')
      clearPausedState()
      break
    case 'terminated':
      stopDebugging()
      break
  }
}

export async function startDebugging(openTab) {
  stopDebugging()
  const tab = await tabReadyToRun(openTab.id) // RUN-35: a new file gets its path when saved
  if (!tab) return
  const store = useStore.getState()
  const backendUrl = store.backendUrl || 'http://127.0.0.1:8008'
  store.setDebugState('running')
  const socket = new WebSocket(window.electron.sidecar.wsUrl(backendUrl, '/api/debug/dap/ws'))
  ws = socket
  // RUN-30: debug with the Python environment picked in the status bar
  const python = store.activeEnvironment?.path || ''
  socket.onopen = () => socket.send(JSON.stringify({ command: 'launch', file_path: tab.path, python }))
  socket.onmessage = (e) => { if (ws === socket) handleMessage(JSON.parse(e.data)) }
  socket.onerror = () => { if (ws === socket) print('stderr', 'Could not connect to the debugger.') }
  socket.onclose = () => { if (ws === socket) stopDebugging() }
  // Breakpoints added or removed while the program runs
  stopWatching = useStore.subscribe((state, previous) => {
    if (!ready || state.breakpoints === previous.breakpoints) return
    for (const [path, breakpoints] of Object.entries(state.breakpoints)) {
      if (breakpoints !== previous.breakpoints[path]) sendBreakpoints(path, breakpoints).catch(() => {})
    }
  })
}

export function stopDebugging() {
  if (!ws) return
  const socket = ws
  ws = null
  socket.close() // the backend stops the program when the connection closes
  stopWatching?.()
  stopWatching = null
  ready = false
  threadId = null
  pending.forEach(({ reject }) => reject(new Error('The debug session ended')))
  pending = new Map()
  clearPausedState()
  useStore.getState().setDebugState('idle')
  print('system', '--- SESSION TERMINATED ---')
}

/** command: continue | next | stepIn | stepOut */
export async function debugCommand(command) {
  if (useStore.getState().debugState !== 'paused') return
  useStore.getState().setDebugState('running')
  clearPausedState()
  try {
    await request(command, { threadId })
  } catch (err) {
    print('stderr', err.message)
  }
}

/** RUN-30: send a line to the program, for input() */
export function sendProgramInput(text) {
  if (ws?.readyState !== WebSocket.OPEN) throw new Error('No debug session is running')
  ws.send(JSON.stringify({ command: 'stdin', text }))
}

export async function evaluateExpression(expression) {
  const body = await request('evaluate', { expression, context: 'repl', ...(frameId !== null ? { frameId } : {}) })
  return body.result
}
