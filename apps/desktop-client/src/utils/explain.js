/**
 * The question for "Explain": the selected code when there is a selection, otherwise the
 * whole file. A short selection used to be ignored, and the whole file was explained instead.
 */
export function explainPrompt(tab, selection) {
  const code = (selection || '').trim()
  if (!code) return `Explain this file step by step: @${tab.name}`
  return `Explain this code from ${tab.name} step by step:\n\`\`\`${tab.language || ''}\n${code}\n\`\`\``
}

/** The selected text of the editor that is on screen, or '' */
export function editorSelection() {
  const editors = window.monaco?.editor?.getEditors?.() || []
  const editor = editors.find((e) => e.hasTextFocus?.()) || editors.find((e) => e.getContainerDomNode?.().isConnected)
  const model = editor?.getModel?.()
  const range = editor?.getSelection?.()
  return model && range && !range.isEmpty() ? model.getValueInRange(range) : ''
}
