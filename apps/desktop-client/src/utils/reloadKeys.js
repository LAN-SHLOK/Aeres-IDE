/**
 * Keys with which the browser inside the app reloads the window. A reload closes every tab
 * without asking, so new files and unsaved text are lost (DATA-19).
 * Only the reload is stopped: the editor (Ctrl+Shift+R refactor) and programs in the terminal
 * (Ctrl+R history search) still get the key. F5 and Shift+F5 belong to the debugger (debugKeys.js).
 */
const RELOAD_KEYS = new Set(['Ctrl+R', 'Ctrl+Shift+R', 'Ctrl+F5', 'Ctrl+Shift+F5'])

export const isReloadKey = (name) => RELOAD_KEYS.has(name)
