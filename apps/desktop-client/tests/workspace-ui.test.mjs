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
globalThis.CustomEvent ??= class extends Event {}
globalThis.addEventListener ??= () => {}
globalThis.dispatchEvent ??= () => {}

const outfile = join(mkdtempSync(join(tmpdir(), 'aeres-test-')), 'bundle.mjs')
await build({
  stdin: {
    contents: `export { useStore, EDITOR_COVERING_VIEWS } from './src/store.js'
      export { errorText, reportError } from './src/utils/fileActions.js'
      export { switchProject, openRecentFolder } from './src/utils/workspaceActions.js'`,
    resolveDir: join(import.meta.dirname, '..'),
  },
  bundle: true, format: 'esm', platform: 'browser', outfile, logLevel: 'error',
  loader: { '.css': 'empty' }, define: { 'import.meta.env': '{}' },
})
const { useStore, EDITOR_COVERING_VIEWS, errorText, reportError, switchProject, openRecentFolder } = await import(pathToFileURL(outfile))
const store = () => useStore.getState()
const tab = (path) => store().tabs.find((t) => t.path === path)

let killed, created
beforeEach(() => {
  killed = []
  created = []
  globalThis.electron = {
    platform: 'win32',
    fs: { getTree: async () => [{ name: 'new.py', path: 'C:/new/new.py', type: 'file' }], readFile: async () => '' },
    terminal: { getAvailableShells: async () => [{ name: 'PowerShell', path: 'powershell.exe' }], kill: async (id) => { killed.push(id) }, create: async (opts) => { created.push(opts); return { id: `t${created.length}` } } },
    env: { scan: async () => [] },
    rag: { interrupt: () => {} },
  }
  useStore.setState({ tabs: [], activeTabId: null, activeSidebarTab: 'files', activeRightTab: 'chat', zenMode: false, toast: null, outputLog: [] })
})

test('UI-27: switching tabs does not jump; a requested line jumps once', () => {
  store().openTab({ path: 'C:/p/a.js', content: 'a' })
  assert.equal(tab('C:/p/a.js').jump, undefined) // opened from the Explorer: no jump, keep the place
  store().openTab({ path: 'C:/p/b.js', content: 'b', line: 40 })
  assert.equal(tab('C:/p/b.js').jump.line, 40)
  // Clicking a tab passes the tab itself: no new jump
  store().openTab(tab('C:/p/a.js'))
  assert.equal(tab('C:/p/a.js').jump, undefined)
})

test('UI-30: the same search result can be shown twice', () => {
  store().openTab({ path: 'C:/p/a.js', content: 'a', line: 7 })
  const first = tab('C:/p/a.js').jump.at
  store().updateTab(tab('C:/p/a.js').id, { jump: undefined }) // the editor showed it
  store().openTab({ path: 'C:/p/a.js', content: 'a', line: 7 })
  assert.equal(tab('C:/p/a.js').jump.line, 7)
  assert.notEqual(tab('C:/p/a.js').jump.at, first)
})

test('UI-28: opening a file leaves views that hide the editor', () => {
  for (const view of EDITOR_COVERING_VIEWS) {
    useStore.setState({ activeSidebarTab: view })
    store().openTab({ path: `C:/p/${view}.js`, content: '' })
    assert.equal(store().activeSidebarTab, 'files', view)
  }
  useStore.setState({ activeSidebarTab: 'git', activeRightTab: 'causemap' })
  store().openTab({ path: 'C:/p/x.js', content: '' })
  assert.equal(store().activeSidebarTab, 'git') // a normal sidebar view stays
  assert.equal(store().activeRightTab, 'chat')
})

test('UI-34: errors show their reason, also when it is a plain string', () => {
  assert.equal(errorText('The filename, directory name, or volume label syntax is incorrect. (os error 123)'),
    'The filename, directory name, or volume label syntax is incorrect. (os error 123)')
  assert.equal(errorText(new Error('denied')), 'denied')
  assert.equal(errorText(undefined), 'unknown error')
})

test('UI-35: in Zen mode an error is shown as a message', () => {
  useStore.setState({ zenMode: true })
  reportError('Could not save a.js: disk full')
  assert.deepEqual(store().toast, { text: 'Could not save a.js: disk full', type: 'error' })
  useStore.setState({ zenMode: false, toast: null })
  reportError('again')
  assert.equal(store().toast, null) // outside Zen mode the Output panel shows it
})

test('UI-31, UI-32: another folder starts clean, with new terminals there', async () => {
  useStore.setState({
    rootPath: 'C:/old', terminals: [{ id: 'old1' }, { id: 'old2' }], activeTerminalId: 'old1',
    tabs: [{ id: 'x', path: 'C:/old/a.py' }], activeTabId: 'x',
    diagnostics: { 'C:/old/a.py': [{ line: 1 }] }, healthScore: 40, healthIssues: [{ message: 'old' }],
    gitStatus: { branch: 'feature/old', files: [] }, breakpoints: { 'C:/old/a.py': [{ line: 3 }] },
    chatMessages: [{ role: 'user', content: 'old' }], agentSteps: [{ type: 'thinking' }],
    activeEnvironment: { id: 'C:/old/.venv/Scripts/python.exe' },
  })
  await switchProject('C:/new')
  const s = store()
  assert.deepEqual(killed, ['old1', 'old2'])
  assert.equal(created.length, 1)
  assert.equal(created[0].cwd, 'C:/new')
  assert.equal(s.rootPath, 'C:/new')
  assert.deepEqual(s.tabs, [])
  assert.deepEqual(s.diagnostics, {})
  assert.equal(s.healthScore, null)
  assert.deepEqual(s.healthIssues, [])
  assert.equal(s.gitStatus.branch, '')
  assert.deepEqual(s.breakpoints, {})
  assert.deepEqual(s.chatMessages, [])
  assert.deepEqual(s.agentSteps, [])
  assert.equal(s.activeEnvironment, null)
  assert.deepEqual(s.terminals.map((t) => t.id), ['t1'])
  assert.equal(s.fileTree[0].name, 'new.py')
})

test('the welcome screen lists recent folders, newest first, without repeats', async () => {
  useStore.setState({ recentFolders: [] })
  for (const folder of ['C:/a', 'C:/b', 'C:/a', 'C:/c', 'C:/d', 'C:/e', 'C:/f']) await switchProject(folder)
  assert.deepEqual(store().recentFolders, ['C:/f', 'C:/e', 'C:/d', 'C:/c', 'C:/a'])
})

test('a recent folder that was deleted is taken off the list and not opened', async () => {
  useStore.setState({ recentFolders: ['C:/gone', 'C:/here'], rootPath: 'C:/here', toast: null })
  globalThis.electron.fs.exists = async (path) => path !== 'C:/gone'
  assert.equal(await openRecentFolder('C:/gone'), false)
  assert.deepEqual(store().recentFolders, ['C:/here'])
  assert.equal(store().rootPath, 'C:/here')
  assert.match(store().toast.text, /no longer exists/)
})

test('Present mode makes text bigger in the light theme, and a second time puts everything back', () => {
  useStore.setState({ theme: 'cutie-dark', presentMode: null, editorSettings: { ...store().editorSettings, fontSize: 14, zoomLevel: 0, minimap: true } })
  store().togglePresentMode()
  assert.equal(store().theme, 'cutie-paper')
  assert.equal(store().editorSettings.fontSize, 20)
  assert.equal(store().editorSettings.zoomLevel, 1)
  assert.equal(store().editorSettings.minimap, false)
  store().togglePresentMode()
  assert.equal(store().theme, 'cutie-dark')
  assert.equal(store().editorSettings.fontSize, 14)
  assert.equal(store().editorSettings.zoomLevel, 0)
  assert.equal(store().editorSettings.minimap, true)
  assert.equal(store().presentMode, null)
})
