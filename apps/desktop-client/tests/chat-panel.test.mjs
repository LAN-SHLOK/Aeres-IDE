// Run with: npm test
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const memory = new Map()
globalThis.localStorage = {
  getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)), removeItem: (k) => memory.delete(k),
}
globalThis.window = globalThis

const outfile = join(mkdtempSync(join(tmpdir(), 'aeres-test-')), 'bundle.mjs')
await build({
  stdin: {
    contents: `export { useStore } from './src/store.js'
      export { finishedStatus, DONE_STATUSES } from './src/utils/batchModernize.js'`,
    resolveDir: join(import.meta.dirname, '..'),
  },
  bundle: true, format: 'esm', platform: 'browser', outfile, logLevel: 'error',
  loader: { '.css': 'empty' }, define: { 'import.meta.env': '{}' },
})
const { useStore, finishedStatus, DONE_STATUSES } = await import(pathToFileURL(outfile))
const store = () => useStore.getState()

let interrupted
beforeEach(() => {
  interrupted = 0
  globalThis.electron = { rag: { interrupt: () => { interrupted++ } } }
  // The chat is closed and a full-width view is open
  useStore.setState({
    rightPanelOpen: false, activeRightTab: 'causemap', activeSidebarTab: 'radar', zenMode: true, agentMode: 'chat',
    agentRunning: false, agentSteps: [], pendingConfirm: null, chatRequests: [], chatAbort: null,
    chatMessages: [], agentMessages: [],
  })
})

const chatIsShown = () => {
  const s = store()
  assert.equal(s.rightPanelOpen, true)
  assert.equal(s.activeRightTab, 'chat')
  assert.equal(s.zenMode, false)
  assert.equal(s.activeSidebarTab, 'files')
}

test("the agent's question opens the chat when it was closed (AI-25)", () => {
  useStore.setState({ agentRunning: true })
  const question = { type: 'needs_confirm', tool: 'run_command', id: 'c1', args: { command: 'npm test' } }
  store().appendAgentStep(question)
  chatIsShown()
  assert.equal(store().agentMode, 'agent')
  assert.deepEqual(store().pendingConfirm, question)
})

test('the end of a task is recorded without the chat being shown (AI-25)', () => {
  useStore.setState({ agentRunning: true })
  store().appendAgentStep({ type: 'done' })
  assert.equal(store().agentRunning, false)
})

test('requests from the editor wait for the chat and open it (AI-37)', () => {
  store().requestChat({ kind: 'chat', text: 'Explain this file: @a.js' })
  chatIsShown()
  assert.equal(store().agentMode, 'chat')
  store().requestChat({ kind: 'agent', text: 'Review this file' })
  assert.equal(store().agentMode, 'agent')
  assert.deepEqual(store().takeChatRequests().map((r) => r.kind), ['chat', 'agent'])
  assert.deepEqual(store().takeChatRequests(), [])
})

test('Interrupt stops a chat answer (AI-36)', () => {
  const answer = new AbortController()
  useStore.setState({ chatAbort: answer })
  store().stopAI()
  assert.equal(answer.signal.aborted, true)
  assert.equal(interrupted, 0) // no agent was running
})

test('Clear stops a running agent and a chat answer (AI-36)', () => {
  const answer = new AbortController()
  useStore.setState({ agentRunning: true, chatAbort: answer, agentSteps: [{ type: 'thinking', content: 'x' }], chatMessages: [{ role: 'user', content: 'q' }] })
  store().clearChat()
  assert.equal(interrupted, 1)
  assert.equal(answer.signal.aborted, true)
  assert.equal(store().agentRunning, false)
  assert.deepEqual(store().agentSteps, [])
  assert.deepEqual(store().chatMessages, [])
})

test('Batch Modernize offers Accept only when the file changed (AI-39)', () => {
  assert.equal(finishedStatus('a = 1\n', ''), 'unchanged')
  assert.equal(finishedStatus('a = 1\n', 'a = 1\r\n'), 'unchanged')
  assert.equal(finishedStatus('a = 1\n', 'a = 2\n'), 'review')
  assert.ok(DONE_STATUSES.includes('unchanged'))
})
