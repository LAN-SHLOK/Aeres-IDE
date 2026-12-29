// monaco-vim expects the ESM Monaco API. Point it at the instance the editor already
// uses instead of bundling a second copy. CodeCanvas sets window.monaco before importing it.
export const { KeyCode, Position, Range, Selection, SelectionDirection, editor } = window.monaco
