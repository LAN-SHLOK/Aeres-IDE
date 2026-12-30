import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findConflicts, keptLines } from '../src/utils/mergeConflicts.js'

const text = `start
<<<<<<< HEAD
mine
||||||| base
old
=======
theirs
>>>>>>> other
end
<<<<<<< HEAD
not finished`.split('\n')

test('each side of a merge conflict can be kept', () => {
  const found = findConflicts(text)
  assert.deepEqual(found, [{ start: 2, base: 4, middle: 6, end: 8 }])
  assert.deepEqual(keptLines(text, found[0], 'current'), ['mine'])
  assert.deepEqual(keptLines(text, found[0], 'incoming'), ['theirs'])
  assert.deepEqual(keptLines(text, found[0], 'both'), ['mine', 'theirs'])
})
