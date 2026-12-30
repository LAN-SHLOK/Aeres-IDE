/** Every terminal of the bottom panel is started here. */
import { useStore } from '../store.js'
import { reportError } from './fileActions.js'
import { setting } from './settingsDefaults.js'

/**
 * The profile a new terminal uses: the one asked for, else Settings, Default terminal.
 * Null means the built-in default (PowerShell on Windows), which is also what commands are typed into.
 */
export async function pickTerminalProfile(terminal, wanted) {
  if (!terminal?.profiles) return null
  const id = wanted || setting(useStore.getState().editorSettings, 'terminalDefaultProfile')
  if (!id || id === 'auto') return null
  try {
    return (await terminal.profiles()).find((p) => p.id === id && p.available !== false) || null
  } catch {
    return null
  }
}

/**
 * Open a terminal and show it.
 *   command  typed into it once it is ready
 *   reuse    use the terminal with this name, or the active one when no name is given
 *   profile  id of a terminal profile (Git Bash, a WSL distro...). Without one, a terminal that
 *            gets no command opens the default terminal from Settings.
 */
export async function openTerminal({ cwd, shell, name, command, reuse, profile } = {}) {
  const terminal = window.electron?.terminal
  if (!terminal) return null
  const store = useStore.getState()
  // Commands are written for the built-in shell, so they never go into a Git Bash or WSL tab
  const reusable = store.terminals.filter((t) => !t.profile || t.profile === 'powershell')
  let id = (reuse && reusable.find((t) => (name ? t.name === name : t.id === store.activeTerminalId))?.id) || null
  const isNew = !id
  if (isNew) {
    try {
      const chosenProfile = !shell && (profile || !command) ? await pickTerminalProfile(terminal, profile) : null
      if (chosenProfile) {
        id = (await terminal.create({ cwd: cwd || store.rootPath || undefined, profile: chosenProfile.id, env: store.activeEnvironment })).id
        store.addTerminal({ id, name: name || chosenProfile.name, profile: chosenProfile.id, kind: chosenProfile.kind })
      } else {
        const shells = await terminal.getAvailableShells()
        const chosen = shells.find((s) => s.path === shell) || shells[0]
        id = (await terminal.create({ cwd: cwd || store.rootPath || undefined, shell: chosen?.path, env: store.activeEnvironment })).id
        store.addTerminal({ id, name: name || chosen?.name || 'terminal' })
      }
    } catch (err) {
      reportError(`The terminal could not be started: ${err?.message || err}`)
      return null
    }
  }
  useStore.setState({ terminalPanelOpen: true, activeTerminalId: id })
  setTimeout(() => window.dispatchEvent(new CustomEvent('aeres:select-terminal-tab', { detail: 'terminal' })), 50)
  if (command) setTimeout(() => terminal.write(id, `${command}\r`), isNew ? 500 : 0)
  return id
}

/** A file name for a terminal command. Nothing in the name can be run by the shell. */
export function quote(text) {
  return window.electron?.platform === 'win32'
    ? `'${text.replace(/['\u2018-\u201b]/g, '$&$&')}'` // PowerShell also accepts curly quotes
    : `'${text.replace(/'/g, `'\\''`)}'`
}

export function openLiveServer(path, name) {
  const file = quote(path)
  const command = window.electron?.platform === 'win32'
    ? `npx -y live-server ${file}; if (!$?) { Invoke-Item -LiteralPath ${file} }`
    : `npx -y live-server ${file} || xdg-open ${file} || open ${file}`
  return openTerminal({ name: `Server: ${name}`, command })
}
