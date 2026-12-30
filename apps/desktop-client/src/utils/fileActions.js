/**
 * Every save, close and reload of an editor tab goes through this file, so the
 * same safety checks apply everywhere (Ctrl+S, menu, auto-save, closing).
 */
import { useStore } from '../store.js'
import { askSaveChanges, askUser } from './ask.js'
import { detectLanguage } from './langDetect.js'
import { baseName, isAbsolutePath, isDatabaseFile, pathKey, samePath, sameText } from './paths.js'

const getTab = (id) => useStore.getState().tabs.find((t) => t.id === id)

/** The reason of a failure. The app's file commands fail with a plain string, which has no .message (UI-34). */
export function errorText(err) {
  if (typeof err === 'string') return err || 'unknown error'
  return err?.message || (err ? String(err) : '') || 'unknown error'
}

/** Show an error where the user can see it: the Output tab of the bottom panel. */
export function reportError(message) {
  const store = useStore.getState()
  store.appendOutputLog('error', message)
  store.showOutputPanel()
}

/** Tabs that belong to a real text file on disk. */
const isDiskTab = (tab) => !!tab && !tab.virtual && isAbsolutePath(tab.path) && !isDatabaseFile(tab.path)

/** After a file was written by something else (AI edit, generated test), update its open tab. */
export function applyWrittenContent(path, content) {
  const store = useStore.getState()
  for (const tab of store.tabs) {
    if (samePath(tab.path, path)) {
      store.updateTab(tab.id, { content, savedContent: content, isDirty: false, conflict: false })
    }
  }
}

async function saveAs(tab) {
  const suggested = /\.[^./\\]+$/.test(tab.name || '') ? tab.name : `${tab.name || 'untitled'}.txt`
  const target = await window.electron.fs.saveDialog(suggested)
  if (!target) return false
  const content = getTab(tab.id)?.content ?? tab.content ?? ''
  await window.electron.fs.writeFile(target, content) // the system dialog already asked about replacing
  const store = useStore.getState()
  const other = store.tabs.find((t) => t.id !== tab.id && samePath(t.path, target))
  if (other) store.closeTab(other.id)
  const name = baseName(target)
  store.updateTab(tab.id, {
    path: target, name, language: detectLanguage(name), virtual: false,
    savedContent: content, isDirty: !sameText(getTab(tab.id)?.content, content), conflict: false,
  })
  return true
}

async function doSave(id, { auto, as, transform }) {
  const tab = getTab(id)
  if (!tab || !window.electron?.fs) return false
  if (isDatabaseFile(tab.path)) return true // nothing to save as text
  if (tab.content === undefined) return true // not loaded yet, so nothing was edited

  if (transform) {
    const changed = transform(tab.content)
    if (changed !== tab.content) useStore.getState().setTabContent(id, changed)
  }
  const content = getTab(id).content

  if (as || !isDiskTab(tab)) return auto ? false : saveAs(tab)
  if (auto && tab.conflict) return false
  // Auto-save never empties a file that has text: that is almost always an accident (DATA-18).
  // The tab stays marked as changed, and Ctrl+S still saves it.
  if (auto && content === '' && tab.savedContent) return false

  if (tab.savedContent !== undefined) {
    let disk = null
    try {
      disk = await window.electron.fs.readFile(tab.path)
    } catch (err) {
      const exists = await window.electron.fs.exists(tab.path)
      if (exists) throw err // cannot check what is there, so do not write over it
      if (auto) return false // deleted elsewhere: only an explicit save brings it back
    }
    if (disk !== null && !sameText(disk, tab.savedContent) && !sameText(disk, content)) {
      if (auto) {
        flagConflict(tab)
        return false
      }
      const overwrite = await askUser(
        `${tab.name} was changed by another program since you opened it.\n\nOK: replace it with your version.\nCancel: do not save.`
      )
      if (!overwrite) return false
    }
  }

  await window.electron.fs.writeFile(tab.path, content)
  const live = getTab(id)
  if (live) {
    useStore.getState().updateTab(id, {
      savedContent: content, conflict: false, isDirty: !sameText(live.content, content),
    })
  }
  return true
}

function flagConflict(tab) {
  if (tab.conflict) return
  useStore.getState().updateTab(tab.id, { conflict: true })
  reportError(`${tab.name} was changed by another program while you have unsaved edits. Auto-save is paused for this file. Press Ctrl+S to choose which version to keep.`)
}

const queues = new Map()

/**
 * RUN-35: get a tab ready to run or debug. Saves it when it has edits or is not a file yet
 * (a new file, the Editor Playground), which may ask for a name and give it a new path.
 * Returns the tab as it is after saving, or null when it was not saved.
 */
export async function tabReadyToRun(id) {
  const tab = getTab(id)
  if (!tab) return null
  if ((tab.isDirty || !isDiskTab(tab)) && !(await saveTab(id))) return null
  const saved = getTab(id)
  return isDiskTab(saved) ? saved : null
}

/**
 * Save one tab. Returns true when nothing is left unsaved, false when it was not saved.
 * Saves of the same tab run one after another.
 */
export function saveTab(id, options = {}) {
  const run = (queues.get(id) || Promise.resolve()).then(async () => {
    try {
      return await doSave(id, options)
    } catch (err) {
      const tab = getTab(id)
      const message = `Could not save ${tab?.name || 'file'}: ${err?.message || err}`
      console.error('[saveTab]', message)
      // Auto-save retries often, so report the same failure only once
      if (!options.auto || tab?.saveError !== message) reportError(message)
      if (tab) useStore.getState().updateTab(id, { saveError: message })
      return false
    }
  })
  queues.set(id, run)
  run.then((ok) => {
    if (queues.get(id) === run) queues.delete(id)
    if (ok && getTab(id)?.saveError) useStore.getState().updateTab(id, { saveError: null })
  })
  return run
}

/** Ask about unsaved changes in these tabs. Returns true when it is safe to close them. */
export async function confirmUnsaved(tabs) {
  for (const { id } of tabs) {
    const tab = getTab(id)
    if (!tab?.isDirty) continue
    const answer = await askSaveChanges(tab.name)
    if (answer === 'cancel') return false
    if (answer === 'save' && !(await saveTab(id))) return false
  }
  return true
}

export async function requestCloseTab(id) {
  const tab = getTab(id)
  if (tab && (await confirmUnsaved([tab]))) useStore.getState().closeTab(id)
}

export async function requestCloseAll() {
  const store = useStore.getState()
  if (await confirmUnsaved(store.tabs.filter((t) => !t.isPinned))) store.closeAllTabs()
}

export async function requestCloseOthers() {
  const store = useStore.getState()
  const others = store.tabs.filter((t) => !t.isPinned && t.id !== store.activeTabId)
  if (await confirmUnsaved(others)) store.closeOtherTabs()
}

/** Files changed on disk (git pull, another editor): refresh the tabs that have no edits. */
export async function reloadChangedTabs() {
  if (!window.electron?.fs) return
  for (const tab of useStore.getState().tabs.filter(isDiskTab)) {
    if (tab.savedContent === undefined) continue
    let disk
    try {
      disk = await window.electron.fs.readFile(tab.path)
    } catch {
      continue // deleted or unreadable: keep what the user has
    }
    const live = getTab(tab.id)
    // Skip when the tab was saved, renamed or closed while we were reading
    if (!live || live.path !== tab.path || live.savedContent !== tab.savedContent) continue
    if (sameText(disk, live.savedContent)) continue
    if (!live.isDirty || sameText(disk, live.content)) {
      useStore.getState().updateTab(live.id, { content: disk, savedContent: disk, isDirty: false, conflict: false })
    } else {
      flagConflict(live)
    }
  }
}

/** A file or folder was renamed: move its open tabs to the new path, keeping unsaved edits. */
export function moveTabs(oldPath, newPath) {
  const store = useStore.getState()
  const from = pathKey(oldPath)
  for (const tab of store.tabs) {
    const key = pathKey(tab.path)
    if (key !== from && !key.startsWith(`${from}/`)) continue
    const path = newPath + tab.path.slice(oldPath.length)
    const name = baseName(path)
    store.updateTab(tab.id, { path, name, language: detectLanguage(name) })
  }
}

/** Moves a file or folder to the Recycle Bin, or asks where there is none. Returns false when it is kept. */
export async function deletePath(path) {
  try {
    await window.electron.fs.delete(path)
  } catch (err) {
    // For example a network drive
    if (!(await askUser(`"${baseName(path)}" could not be moved to the Recycle Bin (${err?.message || err}).\n\nDelete it permanently?`, { ok: 'Delete' }))) return false
    await window.electron.fs.delete(path, true)
  }
  return true
}
