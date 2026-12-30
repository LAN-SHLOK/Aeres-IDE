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
      export * from './src/utils/fileActions.js'
      export { confirmUpload } from './src/utils/gitCommit.js'
      `,
    resolveDir: join(import.meta.dirname, '..'),
  },
  bundle: true, format: 'esm', platform: 'browser', outfile, logLevel: 'error',
  loader: { '.css': 'empty' }, define: { 'import.meta.env': '{}' },
})
const { useStore, saveTab, requestCloseTab, reloadChangedTabs, moveTabs, confirmUpload } = await import(pathToFileURL(outfile))

let files, answers, asked
const FILE = 'C:/p/a.js'
const store = () => useStore.getState()
const tab = (path = FILE) => store().tabs.find((t) => t.path === path)

beforeEach(async () => {
  files = { [FILE]: 'old' }
  answers = []
  asked = []
  globalThis.confirm = (text) => { asked.push(text); assert.ok(answers.length, `Unexpected question: ${text}`); return answers.shift() }
  globalThis.electron = {
    platform: 'win32',
    fs: {
      readFile: async (p) => { if (!(p in files)) throw new Error('not found'); return files[p] },
      writeFile: async (p, text) => { files[p] = text },
      exists: async (p) => p in files,
      saveDialog: async () => 'C:/p/new.js',
    },
  }
  useStore.setState({ tabs: [], activeTabId: null, outputLog: [] })
  await store().openTab({ path: FILE, name: 'a.js', content: 'old' })
})

const edit = (text, path) => store().setTabContent(tab(path).id, text)

test('save writes the file and clears the dirty mark', async () => {
  edit('new')
  assert.equal(tab().isDirty, true)
  assert.equal(await saveTab(tab().id), true)
  assert.equal(files[FILE], 'new')
  assert.equal(tab().isDirty, false)
})

test('a failed save keeps the edits and tells the user', async () => {
  edit('new')
  electron.fs.writeFile = async () => { throw new Error('disk full') }
  assert.equal(await saveTab(tab().id), false)
  assert.equal(tab().isDirty, true)
  assert.match(JSON.stringify(store().outputLog), /disk full/)
})

test('changes made by another program are not overwritten without asking', async () => {
  edit('mine')
  files[FILE] = 'theirs'
  assert.equal(await saveTab(tab().id, { auto: true }), false)
  assert.equal(files[FILE], 'theirs')
  answers = [false]
  assert.equal(await saveTab(tab().id), false)
  assert.equal(files[FILE], 'theirs')
  answers = [true]
  assert.equal(await saveTab(tab().id), true)
  assert.equal(files[FILE], 'mine')
})

test('closing an edited tab: cancel, save and discard', async () => {
  edit('new')
  answers = [false, false]
  await requestCloseTab(tab().id)
  assert.equal(tab().content, 'new')
  answers = [true]
  await requestCloseTab(tab().id)
  assert.equal(tab(), undefined)
  assert.equal(files[FILE], 'new')

  await store().openTab({ path: FILE, name: 'a.js', content: 'new' })
  edit('unwanted')
  answers = [false, true]
  await requestCloseTab(tab().id)
  assert.equal(tab(), undefined)
  assert.equal(files[FILE], 'new')
})

test('files changed on disk are reloaded only when there are no edits', async () => {
  files[FILE] = 'pulled'
  await reloadChangedTabs()
  assert.equal(tab().content, 'pulled')
  assert.equal(tab().isDirty, false)
  edit('mine')
  files[FILE] = 'pulled again'
  await reloadChangedTabs()
  assert.equal(tab().content, 'mine')
})

test('renaming a folder moves its open tabs and keeps edits', () => {
  edit('mine')
  moveTabs('C:/p', 'C:/q')
  assert.equal(tab('C:/q/a.js').content, 'mine')
})

test('nothing with secrets is uploaded when the user cancels', async () => {
  let ignored = false
  electron.git = {
    uploadCheck: async () => ({ secrets: ignored ? [] : ['.env'], bulky: [], total: 3 }),
    addIgnores: async () => { ignored = true },
  }
  answers = [false, false]
  assert.equal(await confirmUpload('C:/p'), false)
  answers = [true, true]
  assert.equal(await confirmUpload('C:/p'), true)
  assert.equal(ignored, true)
})
