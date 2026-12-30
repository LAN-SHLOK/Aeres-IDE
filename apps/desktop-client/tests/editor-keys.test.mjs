// Run with: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyOutsideText } from '../src/utils/editorSync.js'
import { terminalKeyAction } from '../src/utils/terminalKeys.js'
import { isReloadKey } from '../src/utils/reloadKeys.js'

/** The parts of a Monaco model used here, with the same rules: version 1 when new, setValue clears undo. */
function fakeModel(text = '') {
  let version = 1
  let undo = []
  return {
    getValue: () => text,
    getVersionId: () => version,
    getFullModelRange: () => ({}),
    setValue(v) { text = v; version++; undo = [] },
    pushEditOperations(_s, [{ text: v }]) { undo.push(text); text = v; version++ },
    undo() { if (undo.length) { text = undo.pop(); version++ } },
  }
}

test('a tab that opens empty and then gets the file text cannot be undone to empty (DATA-18)', () => {
  const model = fakeModel('')
  assert.equal(applyOutsideText(model, 'file text'), 'loaded')
  model.undo()
  assert.equal(model.getValue(), 'file text')
})

test('later outside changes, such as an AI edit, can still be undone', () => {
  const model = fakeModel('')
  applyOutsideText(model, 'v1')
  assert.equal(applyOutsideText(model, 'v2 from AI'), 'edited')
  model.undo()
  assert.equal(model.getValue(), 'v1')
})

const key = (k, mods = {}) => ({ type: 'keydown', key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods })

test('Ctrl+V in the terminal is left to the single paste event (RUN-26)', () => {
  assert.equal(terminalKeyAction(key('v', { ctrlKey: true }), false), 'native-paste')
  assert.equal(terminalKeyAction(key('V', { ctrlKey: true, shiftKey: true }), false), 'native-paste')
  assert.equal(terminalKeyAction(key('c', { ctrlKey: true }), true), 'copy')
  assert.equal(terminalKeyAction(key('c', { ctrlKey: true }), false), 'default') // stops the program
  assert.equal(terminalKeyAction(key('v'), false), 'default')
  assert.equal(terminalKeyAction({ ...key('v', { ctrlKey: true }), type: 'keyup' }, false), 'default')
})

test('keys that reload the window are recognised (DATA-19)', () => {
  for (const name of ['Ctrl+R', 'Ctrl+Shift+R', 'Ctrl+F5', 'Ctrl+Shift+F5']) assert.ok(isReloadKey(name), name)
  for (const name of ['Ctrl+T', 'R', 'F5', 'Ctrl+Shift+P']) assert.ok(!isReloadKey(name), name)
})
