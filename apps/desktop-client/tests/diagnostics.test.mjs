// Run with: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toMarker, toMarkers } from '../src/utils/diagnostics.js'

test('RUN-28: a save-check problem lands on its own line with its own severity', () => {
  // The shape check_diagnostics in lib.rs returns
  const marker = toMarker({ source: 'eslint', message: "'x' is not defined.", line: 7, startColumn: 3, endLine: 7, endColumn: 4, severity: 'Error' })
  assert.deepEqual(
    { line: marker.line, startColumn: marker.startColumn, endColumn: marker.endColumn, severity: marker.severity },
    { line: 7, startColumn: 3, endColumn: 4, severity: 'error' },
  )
  assert.equal(toMarker({ message: 'unused', line: 12, severity: 'Warning' }).severity, 'warning')
  assert.equal(toMarker({ message: 'note', line: 2, severity: 'Info' }).severity, 'info')
})

test('a save-check problem without columns marks the whole line', () => {
  const marker = toMarker({ message: 'SyntaxError', line: 4, severity: 'Error' })
  assert.equal(marker.line, 4)
  assert.equal(marker.startColumn, 1)
  assert.ok(marker.endColumn > 1)
})

test('language-server problems still work (0-based range, number severity)', () => {
  const [marker] = toMarkers([{ message: 'bad', severity: 2, range: { start: { line: 9, character: 0 }, end: { line: 9, character: 5 } } }])
  assert.deepEqual(
    { line: marker.line, startColumn: marker.startColumn, endLine: marker.endLine, endColumn: marker.endColumn, severity: marker.severity },
    { line: 10, startColumn: 1, endLine: 10, endColumn: 6, severity: 'warning' },
  )
})

test('broken input never throws', () => {
  assert.deepEqual(toMarkers(null), [])
  assert.equal(toMarker({ message: 'x', line: 0 }).line, 1)
})
