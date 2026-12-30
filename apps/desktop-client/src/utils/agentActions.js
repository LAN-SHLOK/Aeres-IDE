/** Carries out the agent's actions after the user pressed Accept. */
import { useStore } from '../store.js'
import { openTerminal } from './terminalActions.js'
import { applyWrittenContent, deletePath, saveTab } from './fileActions.js'
import { baseName, samePath, sameText } from './paths.js'
import { askUser } from './ask.js'

const EDIT_TOOLS = ['write_file', 'edit_file', 'multi_edit_file']

async function applyEdit(tool, args) {
  const openTab = useStore.getState().tabs.find((t) => samePath(t.path, args.file_path))
  // Unsaved typing would be lost when the file is written: save it first
  if (openTab?.isDirty && !(await saveTab(openTab.id))) {
    throw new Error(`${openTab.name} has unsaved changes that could not be saved`)
  }
  const { fs } = window.electron
  const target = window.electron.rag.resolvePath(args.file_path, useStore.getState().rootPath)
  const before = target && (await fs.exists(target)) ? await fs.readFile(target) : null
  const res = await window.electron.rag.applyAgentEdit({ tool, args, rootPath: useStore.getState().rootPath })
  if (!res.success) throw new Error(res.error || 'The edit could not be applied')
  const after = await fs.readFile(res.path)
  applyWrittenContent(res.path, after)
  useStore.setState((s) => {
    const first = s.agentChanges.find((c) => samePath(c.path, res.path))
    return { agentChanges: [...s.agentChanges.filter((c) => c !== first), { path: res.path, before: first ? first.before : before, after }] }
  })
  return `File edit successfully applied: ${res.path}`
}

async function runInTerminal(command) {
  if (!(await openTerminal({ name: 'Agent', command }))) throw new Error('The terminal could not be started')
  return 'The command was started in the terminal. Its output is shown to the user only.'
}

/** Returns { success, result } or { success: false, error }. */
export async function performAgentAction({ tool, args }) {
  try {
    if (EDIT_TOOLS.includes(tool)) return { success: true, result: await applyEdit(tool, args) }
    if (tool === 'run_in_terminal') return { success: true, result: await runInTerminal(args.command) }
    if (tool === 'open_browser') {
      if (!/^https?:\/\//i.test(args.url || '')) throw new Error('Only web addresses can be opened')
      await window.electron.fs.openExternal(args.url)
      return { success: true, result: `Opened ${args.url}` }
    }
    return { success: true, result: '' } // run_command: the backend runs it after approval
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
}

/** Puts every file back to how it was before the current agent task. Commands cannot be undone. */
export async function undoAgentChanges() {
  const { fs } = window.electron
  const store = useStore.getState()
  const left = []
  for (const change of store.agentChanges) {
    const { path, before, after } = change
    try {
      const exists = await fs.exists(path)
      const edited = store.tabs.find((t) => samePath(t.path, path))?.isDirty || (exists && !sameText(await fs.readFile(path), after))
      if (edited && !(await askUser(`${baseName(path)} was edited after the agent changed it. Undo it anyway? Those later edits are lost.`, { ok: 'Undo it', cancel: 'Leave it' }))) {
        left.push(change)
        continue
      }
      if (before !== null) {
        await fs.writeFile(path, before)
        applyWrittenContent(path, before)
      } else if (exists) {
        // The agent created it
        if (!(await deletePath(path))) { left.push(change); continue }
        const tab = useStore.getState().tabs.find((t) => samePath(t.path, path))
        if (tab) useStore.getState().closeTab(tab.id)
      }
    } catch (err) {
      left.push(change)
      store.showToast(`${baseName(path)} could not be restored: ${err?.message || err}`, 'error')
    }
  }
  useStore.setState({ agentChanges: left })
  if (!left.length) store.showToast('All file changes of this task are undone')
}
