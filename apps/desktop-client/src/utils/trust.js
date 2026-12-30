/**
 * Code checks and completion start tools of the project itself (its Python, `cargo check` with build
 * scripts...), and its .git folder can name programs Git starts (hooks, filters). A folder from someone
 * else could use that to run its code, so the user decides once.
 */
import { useStore } from '../store.js'
import { askUser } from './ask.js'
import { baseName, pathKey } from './paths.js'

export const isTrusted = (root = useStore.getState().rootPath) => !!root && useStore.getState().trustedFolders[pathKey(root)] === true

export const setTrust = (root, trusted) =>
  useStore.setState((s) => ({ trustedFolders: { ...s.trustedFolders, [pathKey(root)]: trusted } }))

let asking = null
export async function askTrust(root) {
  if (!root || pathKey(root) in useStore.getState().trustedFolders || asking === root) return
  asking = root
  const yes = await askUser(
    `Do you trust the authors of the files in "${baseName(root)}"?\n\nCode checks, suggestions and the project's Git settings (hooks, filters) start tools of the project, which can run its code. Without trust, those stay off. You can still read and edit everything.`,
    { ok: 'Yes, I trust them', cancel: 'No' },
  ).finally(() => { asking = null })
  setTrust(root, yes)
  if (yes) await useStore.getState().refreshEnvironments()
}
