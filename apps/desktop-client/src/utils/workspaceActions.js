/**
 * Shared Workspace Actions
 * Centralized logic for opening folders and resetting terminals
 * so every call site (Ctrl+O, FileTree, WelcomeScreen, MainMenu, CommandPalette)
 * behaves consistently.
 */
import { useStore } from '../store.js'
import { openTerminal } from './terminalActions.js'
import { confirmUnsaved } from './fileActions.js'
import { stopDebugging } from './dapClient.js'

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

  await switchProject(folderPath)
  return folderPath
}

/** Opens a folder from the recent list. A folder that is gone is taken off the list. */
export async function openRecentFolder(folderPath) {
  const e = window.electron
  if (!e) return false
  if (!(await e.fs.exists(folderPath))) {
    useStore.getState().forgetRecentFolder(folderPath)
    useStore.getState().showToast?.(`${folderPath} no longer exists, so it was removed from the list.`)
    return false
  }
  if (!(await confirmUnsaved(useStore.getState().tabs))) return false
  await switchProject(folderPath)
  return true
}

/**
 * Make folderPath the open project. Stops what still works on the old one (AI, debugger,
 * terminals) and clears its tabs, problems, Git state, breakpoints and chat (UI-31, UI-32).
 */
export async function switchProject(folderPath) {
  const e = window.electron
  const store = useStore.getState()
  store.stopAI()
  stopDebugging()

  // Terminals run in the old folder: a command typed there would run in the wrong project
  for (const term of store.terminals || []) {
    try {
      await e.terminal.kill(term.id)
    } catch { /* already gone */ }
  }
  store.resetProjectState(folderPath)
  useStore.getState().addRecentFolder?.(folderPath)

  let tree = await e.fs.getTree(folderPath)
  // Rust may return the root folder itself
  if (tree && !Array.isArray(tree) && tree.children) tree = tree.children
  useStore.getState().setFileTree(Array.isArray(tree) ? tree : [])

  // The project's Python environment, then a terminal in the new folder
  await useStore.getState().refreshEnvironments()
  await openTerminal({ cwd: folderPath })
}
