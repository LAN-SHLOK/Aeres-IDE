/**
 * What a key press in the terminal does, before xterm sees it.
 *
 * Ctrl+V must not paste by itself: the browser also sends a paste event, which xterm handles
 * (with bracketed paste, so a pasted command is not run line by line). Pasting here as well
 * sent the text twice (RUN-26). Returning 'native-paste' lets only that paste event happen.
 */
export function terminalKeyAction(event, hasSelection) {
  if (event.type !== 'keydown' || !event.ctrlKey || event.altKey || event.metaKey) return 'default'
  const key = event.key.toLowerCase()
  if (key === 'c' && !event.shiftKey && hasSelection) return 'copy'
  if (key === 'v') return 'native-paste' // Ctrl+V and Ctrl+Shift+V
  return 'default'
}
