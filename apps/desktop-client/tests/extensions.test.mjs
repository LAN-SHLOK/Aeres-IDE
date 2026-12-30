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
    contents: `export { useStore } from './src/store.js'
      export { extensionHost } from './src/utils/extensionHost.js'
      export { startExtensionAutoload } from './src/utils/extensionAutoload.js'
      export { gitignoreQuestion } from './src/utils/gitCommit.js'`,
    resolveDir: join(import.meta.dirname, '..'),
  },
  bundle: true, format: 'esm', platform: 'browser', outfile, logLevel: 'error',
  loader: { '.css': 'empty' }, define: { 'import.meta.env': '{}' },
})
const { useStore, extensionHost, startExtensionAutoload, gitignoreQuestion } = await import(pathToFileURL(outfile))
const store = () => useStore.getState()

let disk, asked, answers, toasts, logs
const CODE = "module.exports = { activate: (c, api) => { api.log('started'); api.onDidSaveTextDocument(() => api.log('saved')) } }"

beforeEach(async () => {
  memory.clear()
  await extensionHost.unloadAll()
  disk = { 'C:/a': ['docker', 'mine'], 'C:/b': [] }
  asked = []
  answers = []
  toasts = []
  logs = []
  globalThis.confirm = (text) => { asked.push(text); return answers.length ? answers.shift() : true }
  globalThis.electron = {
    fs: { readFile: async () => CODE },
    extensions: {
      installed: async (root) => (disk[root] || []).map((id) => (id === 'mine' ? { id, name: 'My extension', desc: 'From a folder' } : id)),
      install: async (id, root) => { if (id === 'broken') throw new Error('No space left'); disk[root].push(id); return { success: true } },
      uninstall: async (id, root) => { disk[root] = disk[root].filter((x) => x !== id) },
    },
  }
  useStore.setState({
    rootPath: null, installedExtensions: [], disabledExtensions: [], disabledExtensionsByProject: {},
    disabledExtensionsMigrated: true, extensionInfo: {}, trustedFolders: {},
    showToast: (text, type) => toasts.push([text, type]),
    appendOutputLog: (type, msg) => logs.push(msg),
  })
})

test('installed list includes extensions loaded from a folder, with their manifest name', async () => {
  useStore.setState({ rootPath: 'C:/a' })
  await store().refreshExtensions()
  assert.deepEqual(store().installedExtensions, ['docker', 'mine'])
  assert.equal(store().extensionInfo.mine.name, 'My extension')
})

test('install with no folder open is refused with a clear message', async () => {
  assert.equal(await store().installExtension('docker'), false)
  assert.deepEqual(toasts, [['Open a project folder first: extensions are saved in the project.', 'error']])
  assert.deepEqual(store().installedExtensions, [])
})

test('an install error is shown to the user and nothing is marked installed', async () => {
  useStore.setState({ rootPath: 'C:/b' })
  assert.equal(await store().installExtension('broken'), false)
  assert.match(toasts[0][0], /could not be installed: No space left/)
  assert.deepEqual(store().installedExtensions, [])
  assert.equal(await store().installExtension('editorconfig'), true)
  assert.deepEqual(store().installedExtensions, ['editorconfig'])
})

test('disabled extensions are kept per project, and the old global list moves to the first project', async () => {
  useStore.setState({ disabledExtensionsMigrated: false, disabledExtensions: ['vim-mode'], rootPath: 'C:/a' })
  await store().refreshExtensions()
  assert.deepEqual(store().disabledExtensions, ['vim-mode'])
  useStore.setState({ rootPath: 'C:/b' })
  await store().refreshExtensions()
  assert.deepEqual(store().disabledExtensions, [])
  await store().toggleDisableExtension('docker')
  assert.deepEqual(store().disabledExtensions, ['docker'])
  useStore.setState({ rootPath: 'C:\\A' }) // same folder, written another way
  await store().refreshExtensions()
  assert.deepEqual(store().disabledExtensions, ['vim-mode'])
  assert.deepEqual(store().disabledExtensionsByProject, { 'c:/a': ['vim-mode'], 'c:/b': ['docker'] })
})

test('enabled extensions start when a trusted project opens; untrusted ones do not', async () => {
  const stop = startExtensionAutoload(useStore)
  useStore.setState({ rootPath: 'C:/a' })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(extensionHost.activeExtensions.size, 0, 'folder not trusted yet')
  assert.deepEqual(asked, [])
  useStore.setState({ disabledExtensionsByProject: { 'c:/a': ['mine'] } })
  useStore.setState({ trustedFolders: { 'c:/a': true } })
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual([...extensionHost.activeExtensions.keys()], ['docker'])
  assert.equal(asked.length, 1)
  assert.ok(logs.includes('started'))
  extensionHost.triggerSave({ path: 'C:/a/x.js' })
  assert.ok(logs.includes('saved'))

  // Another project: the old extensions stop, and their save hooks too
  useStore.setState({ rootPath: 'C:/b' })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(extensionHost.activeExtensions.size, 0)
  logs.length = 0
  extensionHost.triggerSave({ path: 'C:/b/x.js' })
  assert.deepEqual(logs, [])
  stop()
})

test('a declined extension is not asked about again when projects are reopened', async () => {
  useStore.setState({ rootPath: 'C:/a', trustedFolders: { 'c:/a': true } })
  globalThis.electron.fs.readFile = async () => CODE + ' // changed'
  answers = [false, false]
  await store().refreshExtensions({ activate: true })
  assert.equal(asked.length, 2) // docker and mine
  await extensionHost.unloadAll()
  await store().refreshExtensions({ activate: true })
  assert.equal(asked.length, 2)
  assert.equal(extensionHost.activeExtensions.size, 0)
})

test('the .gitignore question lists each rule with its reason', () => {
  const text = gitignoreQuestion({
    types: ['node'],
    suggestions: [
      { rule: '.env', reason: 'secret', detail: 'Passwords and keys' },
      { rule: 'node_modules/', reason: 'generated', detail: 'Node.js packages' },
      { rule: '.DS_Store', reason: 'OS', detail: 'macOS folder data' },
    ],
  })
  assert.match(text, /Project type: Node.js/)
  assert.match(text, /Secrets:\n {2}\.env {2}\(Passwords and keys\)/)
  assert.match(text, /Made by tools:\n {2}node_modules\//)
  assert.doesNotMatch(text, /Editor files/)
})
