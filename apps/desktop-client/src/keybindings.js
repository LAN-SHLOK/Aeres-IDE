import { COMMANDS, runCommand } from './commands.js'
import { handleDebugKeys } from './utils/debugKeys.js'
import { isReloadKey } from './utils/reloadKeys.js'

const CHORD_TIME = 1500

// Shortcut -> command. Monaco and debugKeys.js handle the others.
const byKeys = Object.fromEntries(
  Object.entries(COMMANDS).filter(([, c]) => c.keys && !c.editor && !c.elsewhere).map(([id, c]) => [c.keys, id])
)
const chordStarts = new Set(Object.keys(byKeys).filter((k) => k.includes(' ')).map((k) => k.split(' ')[0]))
const NAMES = { Backquote: '`', Equal: '=', NumpadAdd: '=', Minus: '-', NumpadSubtract: '-', Digit0: '0', Numpad0: '0' }

/** "Ctrl+Shift+P" for a key press. */
export function keyName(e) {
  const key = NAMES[e.code] || (e.key?.length === 1 ? e.key.toUpperCase() : e.key)
  return [(e.ctrlKey || e.metaKey) && 'Ctrl', e.shiftKey && 'Shift', e.altKey && 'Alt', key].filter(Boolean).join('+')
}

let started = null // first half of a chord: { keys, time }

/** Called before the editor sees the key, so chords like Ctrl+K Ctrl+S also work there. */
export function handleGlobalKeys(e) {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return
  if (e.getModifierState?.('AltGraph')) return // typing a character such as @ or {
  const name = keyName(e)
  const chord = started && Date.now() - started.time < CHORD_TIME ? `${started.keys} ${name}` : null
  started = null
  if (isReloadKey(name)) e.preventDefault() // never reload the window; the key still reaches the editor or terminal

  // Programs in the terminal use keys such as Ctrl+P, Ctrl+W and Ctrl+K themselves
  const inTerminal = e.target?.closest?.('.xterm')
  if (inTerminal && !/^(Ctrl\+(Shift\+.|`)|(Ctrl\+|Shift\+)?F\d+)$/.test(name)) return

  if (!chord && handleDebugKeys(e)) {
    e.stopPropagation()
    return
  }
  const id = byKeys[chord] || (!chord && byKeys[name])
  if (id) {
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) runCommand(id)
  } else if (!chord && chordStarts.has(name)) {
    started = { keys: name, time: Date.now() }
  }
}
