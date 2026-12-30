// Default values of every setting in Settings. A saved value wins; a missing one uses this.
// Kept in one place so the editor, terminal, chat and the Settings window agree.
export const SETTING_DEFAULTS = {
  // Editor
  fontFamily: "'JetBrains Mono', monospace",
  fontSize: 14,
  lineHeight: 1.6,
  fontLigatures: false,
  tabSize: 2,
  useSpaces: true,
  wordWrap: 'off',
  wordWrapColumn: 80,
  ruler: 0,
  lineNumbers: 'on',
  minimap: true,
  renderWhitespace: 'selection',
  renderLineHighlight: 'all',
  cursorStyle: 'line',
  cursorBlinking: 'smooth',
  smoothCaret: true,
  smoothScrolling: true,
  stickyScroll: true,
  bracketPairColorization: true,
  indentGuides: true,
  autoClosingBrackets: 'always',
  folding: true,
  quickSuggestions: true,
  formatOnSave: false,
  formatOnPaste: true,
  formatOnType: true,
  mouseWheelZoom: true,
  scrollBeyondLastLine: true,
  // Files
  autoSave: 'afterDelay',
  autoSaveDelay: 1000,
  trimTrailingWhitespace: false,
  insertFinalNewline: false,
  // Terminal
  terminalFontSize: 13,
  terminalLineHeight: 1.4,
  terminalCursorStyle: 'block',
  terminalCursorBlink: true,
  terminalScrollback: 5000,
  terminalDefaultProfile: 'auto', // a profile id from the + menu; auto is PowerShell on Windows, bash elsewhere
  // Window and accessibility
  zoomLevel: 0,
  reduceMotion: false,
  // AI
  chatSuggestions: true,
  answerAnimation: 'typewriter',
  typewriterSpeed: 'normal',
  answerStyle: 'organised',
}

/** The value of one setting: the saved one, or the default */
export function setting(editorSettings, key) {
  const value = editorSettings?.[key]
  return value === undefined || value === null ? SETTING_DEFAULTS[key] : value
}
