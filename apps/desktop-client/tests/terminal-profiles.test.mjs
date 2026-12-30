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
      export { openTerminal } from './src/utils/terminalActions.js'`,
    resolveDir: join(import.meta.dirname, '..'),
  },
  bundle: true, format: 'esm', platform: 'browser', outfile, logLevel: 'error',
  loader: { '.css': 'empty' }, define: { 'import.meta.env': '{}' },
})
const { useStore, openTerminal } = await import(pathToFileURL(outfile))
const store = () => useStore.getState()

const PROFILES = [
  { id: 'powershell', name: 'PowerShell', kind: 'windows', available: true },
  { id: 'git-bash', name: 'Git Bash', kind: 'windows', available: true },
  { id: 'wsl:Ubuntu', name: 'Ubuntu', kind: 'wsl', available: true },
]

let created
beforeEach(() => {
  created = []
  globalThis.electron = {
    platform: 'win32',
    terminal: {
      profiles: async () => PROFILES,
      getAvailableShells: async () => [{ name: 'powershell', path: 'powershell.exe' }],
      create: async (opts) => { created.push(opts); return { id: `t${created.length}` } },
      write: async () => {},
    },
  }
  useStore.setState({ terminals: [], activeTerminalId: null, rootPath: 'C:/p', editorSettings: {} })
})

test('a profile from the menu opens a tab named after it', async () => {
  await openTerminal({ profile: 'wsl:Ubuntu' })
  assert.equal(created[0].profile, 'wsl:Ubuntu')
  assert.equal(created[0].shell, undefined)
  assert.equal(store().terminals[0].name, 'Ubuntu')
})

test('the plain + uses the default terminal from Settings, and auto keeps the built-in shell', async () => {
  await openTerminal()
  assert.equal(created[0].profile, undefined)
  assert.equal(created[0].shell, 'powershell.exe')
  store().setEditorSetting('terminalDefaultProfile', 'git-bash')
  await openTerminal()
  assert.equal(created[1].profile, 'git-bash')
  assert.equal(store().terminals[1].name, 'Git Bash')
})

test('commands that Aeres types never go to a Git Bash or WSL tab', async () => {
  store().setEditorSetting('terminalDefaultProfile', 'git-bash')
  await openTerminal({ name: 'Runner', command: 'python a.py' })
  assert.equal(created[0].profile, undefined)
  await openTerminal({ profile: 'wsl:Ubuntu' })
  await openTerminal({ command: 'npm test', reuse: true }) // the active tab is Ubuntu: not reused
  assert.equal(created.length, 3)
  assert.equal(created[2].profile, undefined)
})

test('a default that is gone from this computer falls back to the built-in shell', async () => {
  store().setEditorSetting('terminalDefaultProfile', 'wsl:Removed')
  await openTerminal()
  assert.equal(created[0].profile, undefined)
  assert.equal(created[0].shell, 'powershell.exe')
})
