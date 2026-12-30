/**
 * Questions for the user. Always `await` these.
 * Do not use window.confirm: in the desktop app Tauri replaces it with a version that
 * returns a promise, so `if (window.confirm(...))` is true even when the user cancels.
 */
import { confirm, message } from '@tauri-apps/plugin-dialog'

const inApp = () => '__TAURI_INTERNALS__' in window

/** OK / Cancel question. Returns true only when the user agrees. */
export async function askUser(text, { ok = 'OK', cancel = 'Cancel' } = {}) {
  if (!inApp()) return window.confirm(text)
  return confirm(text, { title: 'Aeres IDE', kind: 'warning', okLabel: ok, cancelLabel: cancel })
}

/** Ask about unsaved changes. Returns 'save', 'discard' or 'cancel'. */
export async function askSaveChanges(name) {
  if (!inApp()) {
    if (window.confirm(`Save changes to ${name} before closing?`)) return 'save'
    return window.confirm(`Close ${name} WITHOUT saving? Your changes will be lost.`) ? 'discard' : 'cancel'
  }
  const answer = await message(`Save changes to ${name} before closing?`, {
    title: 'Aeres IDE', kind: 'warning', buttons: { yes: 'Save', no: "Don't save", cancel: 'Cancel' },
  })
  return { Save: 'save', "Don't save": 'discard' }[answer] || 'cancel'
}
