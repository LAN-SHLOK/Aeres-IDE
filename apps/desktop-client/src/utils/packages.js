import { useStore } from '../store.js'
import { openTerminal, quote } from './terminalActions.js'

const MANAGERS = [['pnpm-lock.yaml', 'pnpm remove'], ['yarn.lock', 'yarn remove'], ['bun.lock', 'bun remove'], ['bun.lockb', 'bun remove']]

/** Removes an npm package with the package manager of the project, so its files and the lock file agree. */
export async function uninstallPackage(name) {
  const { rootPath, showToast } = useStore.getState()
  let command = 'npm uninstall'
  for (const [file, other] of MANAGERS) {
    if (await window.electron.fs.exists(`${rootPath}/${file}`)) command = other
  }
  if (!(await window.electron.fs.exists(`${rootPath}/package.json`))) {
    return showToast(`There is no package.json in the open folder. Remove ${name} in the folder it belongs to.`, 'error')
  }
  await openTerminal({ cwd: rootPath, name: 'Packages', command: `${command} ${quote(name)}` })
}
