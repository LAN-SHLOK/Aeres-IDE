/**
 * Put text that changed outside the editor (file loaded, AI edit, reload from disk) into a Monaco model.
 *
 * A model the user never edited gets the text with setValue, which leaves no undo step. Otherwise
 * a tab that opens empty and then receives the file's text would let Ctrl+Z go back to the
 * empty text, and auto-save would write that over the file (DATA-18).
 * Later changes keep the undo history, so an AI edit can still be undone.
 */
export function applyOutsideText(model, text) {
  if (model.getVersionId() === 1) {
    model.setValue(text)
    return 'loaded'
  }
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null)
  return 'edited'
}
