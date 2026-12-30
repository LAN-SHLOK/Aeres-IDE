/**
 * Every command of the IDE. The menu bar, the command palette, the keyboard and the
 * Keyboard Shortcuts window all read this list, so they always agree.
 *
 * id: { label, keys, run, editor }
 *   keys    shortcut; "Ctrl+K Ctrl+S" means one after the other
 *   editor  Monaco action. Monaco handles its keys itself while the editor has the focus.
 *   hidden  not in the command palette
 */
import { useStore } from './store.js'
import { requestCloseAll, requestCloseOthers, requestCloseTab, reportError, saveTab } from './utils/fileActions.js'
import { detectLanguage } from './utils/langDetect.js'
import { baseName, isDatabaseFile } from './utils/paths.js'
import { setting } from './utils/settingsDefaults.js'
import { openTerminal } from './utils/terminalActions.js'
import { isTrusted, setTrust } from './utils/trust.js'
import { checkForUpdates } from './utils/updates.js'
import { openFolderAndResetTerminals } from './utils/workspaceActions.js'

const REPO = 'https://github.com/LAN-SHLOK/Aeres-IDE'
const SITE = 'https://aeres-ide-web-frontend.vercel.app'

const store = () => useStore.getState()
const send = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }))
const sendDoc = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }))
const open = (url) => window.electron?.fs?.openExternal(url)
const sidebar = (tab) => () => store().setActiveSidebarTab(tab)
const chat = () => useStore.setState({ rightPanelOpen: true, activeRightTab: 'chat' })

function bottomPanel(tab) {
  useStore.setState({ terminalPanelOpen: true })
  setTimeout(() => send('aeres:select-terminal-tab', tab), 50) // wait until the panel is there
}

function currentEditor() {
  const editors = window.monaco?.editor.getEditors() || []
  return editors.find((e) => e.hasTextFocus()) || editors.find((e) => e.getContainerDomNode().isConnected)
}

function runInEditor(action) {
  const editor = currentEditor()
  if (!editor) return
  editor.focus()
  editor.trigger('menu', action)
}

const trimTrailingSpaces = (text) => text.split('\n').map((line) => line.trimEnd()).join('\n')

export async function saveActiveTab(options = {}) {
  const { activeTabId, installedExtensions, disabledExtensions, editorSettings } = store()
  if (!activeTabId) return
  if (editorSettings.formatOnSave) {
    // Languages without a formatter are saved as they are
    await currentEditor()?.getAction('editor.action.formatDocument')?.run().catch(() => {})
  }
  const trim = setting(editorSettings, 'trimTrailingWhitespace') ||
    (installedExtensions.includes('prettier-formatter') && !disabledExtensions.includes('prettier-formatter'))
  const finalNewline = setting(editorSettings, 'insertFinalNewline')
  const transform = (trim || finalNewline)
    ? (text) => {
        let out = trim ? trimTrailingSpaces(text) : text
        if (finalNewline && out && !out.endsWith('\n')) out += '\n'
        return out
      }
    : undefined
  if (!(await saveTab(activeTabId, { ...options, transform }))) return
  const path = store().tabs.find((t) => t.id === activeTabId)?.path
  if (!path) return
  if (isTrusted()) window.electron?.lsp?.checkDiagnostics?.(path)
  const { extensionHost } = await import('./utils/extensionHost.js')
  extensionHost.triggerSave({ path })
}

async function openFile() {
  const result = await window.electron?.fs.openFile()
  const path = Array.isArray(result) ? result[0] : result
  if (!path) return
  const name = baseName(path)
  try {
    const content = isDatabaseFile(name) ? '' : await window.electron.fs.readFile(path)
    store().openTab({ name, path, content, language: detectLanguage(name) })
  } catch (err) {
    reportError(`Could not open ${name}: ${err?.message || err}`)
  }
}

async function saveFocusSession() {
  const name = window.prompt('Enter a name for your Focus Session:')
  if (!name) return
  const result = await store().saveSession(name).catch((err) => ({ error: err.message }))
  if (!result || result.error) return reportError(`The Focus Session was not saved: ${result?.error || 'unknown error'}`)
  sendDoc('aeres:focus-sessions-updated')
  store().showToast(`Focus Session "${name}" saved`)
}

function switchTab(step) {
  store().cycleTabs(step)
}

function toggleTerminal() {
  const { terminalPanelOpen, terminals, setTerminalPanelOpen } = store()
  if (terminalPanelOpen) return setTerminalPanelOpen(false)
  bottomPanel('terminal')
  if (terminals.length === 0) openTerminal()
}

function runSelection() {
  const editor = currentEditor()
  const model = editor?.getModel()
  const selection = editor?.getSelection()
  if (!model || !selection) return
  const text = selection.isEmpty() ? model.getLineContent(selection.startLineNumber) : model.getValueInRange(selection)
  if (text.trim()) openTerminal({ command: text.trim(), reuse: true })
}

async function about() {
  const [{ message }, { getVersion }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/api/app')])
  await message(`Aeres IDE ${await getVersion()}\n\n${REPO}\nMIT License`, { title: 'About Aeres IDE' })
}

function openInBrowser() {
  const url = window.prompt('Address to open in your browser:', 'http://localhost:3000')
  if (/^https?:\/\//i.test(url || '')) open(url)
}

const git = (action) => () => useStore.setState({ activeSidebarTab: 'git', gitRequest: action })
const settings = (category, tab) => () => sendDoc('aeres:open-settings', { category, tab })
const zoom = (change) => () => {
  const { editorSettings, setEditorSetting } = store()
  setEditorSetting('zoomLevel', change ? Math.max(-5, Math.min(5, (editorSettings.zoomLevel || 0) + change)) : 0)
}

export const COMMANDS = {
  // File
  newFile: { label: 'New Text File', keys: 'Ctrl+N', run: () => store().openTab({ name: 'Untitled', path: `untitled_${Date.now()}.txt`, content: '', language: 'plaintext' }) },
  openFile: { label: 'Open File...', run: openFile },
  openFolder: { label: 'Open Folder...', keys: 'Ctrl+O', run: () => openFolderAndResetTerminals() },
  newProject: { label: 'New Project...', run: () => sendDoc('aeres:open-new-project') },
  trust: {
    label: 'Trust the Open Folder',
    run: async () => {
      const { rootPath, showToast, refreshEnvironments } = store()
      if (!rootPath) return
      setTrust(rootPath, true)
      await refreshEnvironments()
      showToast('This folder is trusted. Code checks and suggestions are on.')
    },
  },
  newWindow: { label: 'New Window', keys: 'Ctrl+Shift+N', run: () => window.electron?.window?.newWindow() },
  save: { label: 'Save', keys: 'Ctrl+S', run: () => saveActiveTab() },
  saveAs: { label: 'Save As...', keys: 'Ctrl+Shift+S', run: () => saveActiveTab({ as: true }) },
  closeTab: { label: 'Close Tab', keys: 'Ctrl+W', run: () => store().activeTabId && requestCloseTab(store().activeTabId) },
  closeAllTabs: { label: 'Close All Tabs', keys: 'Ctrl+K Ctrl+W', run: () => requestCloseAll() },
  closeOtherTabs: { label: 'Close Other Tabs', run: () => requestCloseOthers() },
  reopenTab: { label: 'Reopen Closed Tab', keys: 'Ctrl+Shift+T', run: () => store().reopenLastTab() },
  saveSession: { label: 'Save Focus Session...', run: saveFocusSession },
  sessions: { label: 'Focus Sessions...', run: sidebar('sessions') },
  settings: { label: 'Settings', keys: 'Ctrl+,', run: settings() },
  profile: { label: 'Profile and AI Usage', run: settings('profile') },
  colorTheme: { label: 'Color Theme', keys: 'Ctrl+K Ctrl+T', run: settings('themes', 'color') },
  fileIconTheme: { label: 'File Icon Theme', run: settings('themes', 'fileIcons') },
  productIconTheme: { label: 'Product Icon Theme', run: settings('themes', 'productIcons') },
  shortcuts: { label: 'Keyboard Shortcuts', keys: 'Ctrl+K Ctrl+S', run: () => store().setKeybindingsOpen(true) },
  snippets: { label: 'Configure User Snippets', run: () => sendDoc('aeres:open-snippets') },
  signOut: {
    label: 'Sign Out',
    run: () => {
      window.electron?.auth.logout()
      store().setAuthStatus({ authenticated: false, email: null })
    },
  },
  exit: { label: 'Exit', hidden: true, run: () => window.electron?.window?.close() },

  // Edit and selection
  undo: { label: 'Undo', keys: 'Ctrl+Z', editor: 'undo', hidden: true },
  redo: { label: 'Redo', keys: 'Ctrl+Y', editor: 'redo', hidden: true },
  cut: { label: 'Cut', keys: 'Ctrl+X', editor: true, hidden: true, run: () => send('aeres:editor-cut') },
  copy: { label: 'Copy', keys: 'Ctrl+C', editor: true, hidden: true, run: () => send('aeres:editor-copy') },
  paste: { label: 'Paste', keys: 'Ctrl+V', editor: true, hidden: true, run: () => send('aeres:editor-paste') },
  find: { label: 'Find', keys: 'Ctrl+F', editor: 'actions.find' },
  replace: { label: 'Replace', keys: 'Ctrl+H', editor: 'editor.action.startFindReplaceAction' },
  format: { label: 'Format Document', keys: 'Shift+Alt+F', editor: 'editor.action.formatDocument' },
  comment: { label: 'Toggle Line Comment', keys: 'Ctrl+/', editor: 'editor.action.commentLine' },
  fold: { label: 'Toggle Code Folding', editor: 'editor.toggleFold' },
  selectAll: { label: 'Select All', keys: 'Ctrl+A', editor: 'editor.action.selectAll', hidden: true },
  nextMatch: { label: 'Add Next Match to Selection', keys: 'Ctrl+D', editor: 'editor.action.addSelectionToNextFindMatch' },
  cursorBelow: { label: 'Add Cursor Below', keys: 'Ctrl+Alt+Down', editor: 'editor.action.insertCursorBelow' },
  rename: { label: 'Rename Symbol', keys: 'F2', editor: 'editor.action.rename' },

  // View
  palette: { label: 'Command Palette...', keys: 'Ctrl+Shift+P', hidden: true, run: () => store().setPaletteOpen(true) },
  fullScreen: { label: 'Toggle Full Screen', keys: 'F11', run: () => window.electron?.window?.toggleFullScreen() },
  zen: { label: 'Toggle Zen Mode', keys: 'Ctrl+K Z', run: () => store().toggleZenMode() },
  present: { label: 'Present Mode (for projectors: paper theme, bigger text)', keys: 'Ctrl+K P', run: () => store().togglePresentMode() },
  typewriter: { label: 'Toggle Typewriter Mode', run: () => store().toggleTypewriterMode() },
  zoomIn: { label: 'Zoom In', keys: 'Ctrl+=', run: zoom(1) },
  zoomOut: { label: 'Zoom Out', keys: 'Ctrl+-', run: zoom(-1) },
  zoomReset: { label: 'Reset Zoom', keys: 'Ctrl+0', run: zoom(0) },
  wordWrap: {
    label: 'Toggle Word Wrap', keys: 'Alt+Z',
    run: () => store().setEditorSetting('wordWrap', store().editorSettings.wordWrap === 'on' ? 'off' : 'on'),
  },
  explorer: { label: 'Explorer', keys: 'Ctrl+Shift+E', run: sidebar('files') },
  search: { label: 'Search in Files', keys: 'Ctrl+Shift+F', run: sidebar('search') },
  sourceControl: { label: 'Source Control', keys: 'Ctrl+Shift+G', run: sidebar('git') },
  runAndDebug: { label: 'Run and Debug', keys: 'Ctrl+Shift+D', run: sidebar('debug') },
  extensions: { label: 'Extensions', keys: 'Ctrl+Shift+X', run: sidebar('extensions') },
  testing: { label: 'Testing', run: sidebar('testing') },
  radar: { label: 'Dependency Radar', run: sidebar('radar') },
  sunburst: { label: 'Workspace Structure (Sunburst)', run: sidebar('sunburst') },
  problems: { label: 'Problems', keys: 'Ctrl+Shift+M', run: () => bottomPanel('problems') },
  output: { label: 'Output', keys: 'Ctrl+Shift+U', run: () => bottomPanel('output') },
  browser: { label: 'Open Address in Browser...', run: openInBrowser },

  // Go
  goToFile: { label: 'Go to File...', keys: 'Ctrl+P', run: () => store().setQuickOpenOpen(true) },
  goToSymbol: { label: 'Go to Symbol in Editor...', keys: 'Ctrl+Shift+O', editor: 'editor.action.quickOutline' },
  goToLine: { label: 'Go to Line/Column...', keys: 'Ctrl+G', editor: 'editor.action.gotoLine' },
  definition: { label: 'Go to Definition', keys: 'F12', editor: 'editor.action.revealDefinition' },
  implementation: { label: 'Go to Implementations', keys: 'Ctrl+F12', editor: 'editor.action.goToImplementation' },
  references: { label: 'Go to References', keys: 'Shift+F12', editor: 'editor.action.goToReferences' },
  bracket: { label: 'Go to Bracket', keys: 'Ctrl+Shift+\\', editor: 'editor.action.jumpToBracket' },
  cursorBack: { label: 'Previous Cursor Position', keys: 'Ctrl+U', editor: 'cursorUndo' },
  cursorForward: { label: 'Next Cursor Position', editor: 'cursorRedo' },
  nextProblem: { label: 'Next Problem', keys: 'F8', editor: 'editor.action.marker.nextInFiles' },
  previousProblem: { label: 'Previous Problem', keys: 'Shift+F8', editor: 'editor.action.marker.prevInFiles' },
  nextEditor: { label: 'Next Editor Tab', keys: 'Ctrl+PageDown', run: () => switchTab(1) },
  previousEditor: { label: 'Previous Editor Tab', keys: 'Ctrl+PageUp', run: () => switchTab(-1) },

  // Run (F5, F10 and F11 are handled in debugKeys.js, because they depend on the debugger)
  debugStart: { label: 'Start Debugging', keys: 'F5', elsewhere: true, run: () => send('aeres:debug-start') },
  debugStop: { label: 'Stop Debugging', keys: 'Shift+F5', elsewhere: true, run: () => send('aeres:debug-stop') },
  stepOver: { label: 'Step Over', keys: 'F10', elsewhere: true, hidden: true, run: () => send('aeres:debug-step-over') },
  stepInto: { label: 'Step Into', keys: 'F11', elsewhere: true, hidden: true, run: () => send('aeres:debug-step-into') },
  stepOut: { label: 'Step Out', keys: 'Shift+F11', elsewhere: true, hidden: true, run: () => send('aeres:debug-step-out') },
  runFile: { label: 'Run Active File', keys: 'Ctrl+F5', run: () => send('aeres:run-active-file') },
  liveServer: { label: 'Open with Live Server', keys: 'Alt+L', run: () => sendDoc('aeres:open-live-server') },

  // Terminal
  toggleTerminal: { label: 'Toggle Terminal', keys: 'Ctrl+`', run: toggleTerminal },
  newTerminal: { label: 'New Terminal', keys: 'Ctrl+Shift+`', run: () => openTerminal() },
  newTerminalWith: { label: 'New Terminal of a Kind...', run: () => { bottomPanel('terminal'); setTimeout(() => send('aeres:terminal-profiles-menu'), 100) } },
  runSelection: { label: 'Run Selected Text in Terminal', run: runSelection },

  // Git
  gitCommit: { label: 'Git: Commit...', run: sidebar('git') },
  gitPush: { label: 'Git: Push', run: git('push') },
  gitPull: { label: 'Git: Pull', run: git('pull') },
  gitFetch: { label: 'Git: Fetch', run: git('fetch') },

  // AI
  chat: { label: 'AI Chat', keys: 'Ctrl+Alt+C', run: () => { chat(); store().setAgentMode('chat') } },
  agent: { label: 'AI Agent', keys: 'Ctrl+Alt+A', run: () => { chat(); store().setAgentMode('agent') } },
  modernize: { label: 'Modernize Current File', keys: 'Ctrl+Alt+M', run: () => send('aeres:modernize') },
  health: { label: 'Health Scanner', run: () => useStore.setState({ rightPanelOpen: true, activeRightTab: 'health' }) },

  // Help
  docs: { label: 'Documentation', run: () => open(`${SITE}/docs`) },
  releases: { label: 'Release Notes', run: () => open(`${REPO}/releases`) },
  reportIssue: { label: 'Report an Issue', run: () => open(`${REPO}/issues`) },
  license: { label: 'View License', run: () => open(`${REPO}/blob/main/LICENSE`) },
  privacy: { label: 'Privacy Statement', run: () => open(`${SITE}/privacy`) },
  playground: {
    label: 'Editor Playground',
    run: () => store().openTab({
      name: 'Playground.js', path: `playground_${Date.now()}.js`, language: 'javascript',
      content: '// Try out some code here.\n\nconsole.log("Hello, World!");\n',
    }),
  },
  updates: { label: 'Check for Updates...', run: () => checkForUpdates() },
  about: { label: 'About Aeres IDE', run: about },
}

export function runCommand(id) {
  const { run, editor } = COMMANDS[id]
  Promise.resolve(run ? run() : runInEditor(editor)).catch((err) => reportError(err?.message || String(err)))
}
