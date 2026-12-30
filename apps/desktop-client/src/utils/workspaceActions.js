/**
 * Shared Workspace Actions
 * Centralized logic for opening folders and resetting terminals
 * so every call site (Ctrl+O, FileTree, WelcomeScreen, MainMenu, CommandPalette)
 * behaves consistently.
 */
import { useStore } from '../store.js'
import { openTerminal } from './terminalActions.js'
import { confirmUnsaved } from './fileActions.js'

/**
 * Opens a folder picker, updates the workspace rootPath & fileTree,
 * kills all existing terminals, and spawns a fresh terminal at the new cwd.
 *
 * @returns {Promise<string|null>} The selected folder path, or null if cancelled.
 */
export async function openFolderAndResetTerminals() {
  const e = window.electron
  if (!e) return null

  const result = await e.fs.openFolder()
  if (!result) return null

  const folderPath = Array.isArray(result) ? result[0] : result
  if (!folderPath) return null

  // Opening a folder closes every tab, so ask about unsaved edits first
  if (!(await confirmUnsaved(useStore.getState().tabs))) return null

  const store = useStore.getState()

  // 1. Update workspace root path
  store.setRootPath(folderPath)

  // 2. Refresh the file tree
  let tree = await e.fs.getTree(folderPath)
  // Normalize: if Rust returns root object, extract children
  if (tree && !Array.isArray(tree) && tree.children) {
    tree = tree.children
  }
  if (!Array.isArray(tree)) tree = []
  store.setFileTree(tree)

  // 3. Kill all existing terminals (they point to the old folder)
  const existingTerminals = store.terminals || []
  for (const term of existingTerminals) {
    try {
      await e.terminal.kill(term.id)
    } catch { /* already dead */ }
  }
  // Clear terminals and tabs from store to ensure new terminals don't sync to old tab paths
  useStore.setState({ terminals: [], activeTerminalId: null, tabs: [], activeTabId: null })

  // 4. Find the project's Python environment, then start a terminal in the new folder
  await useStore.getState().refreshEnvironments()
  await openTerminal({ cwd: folderPath })

  return folderPath
}
