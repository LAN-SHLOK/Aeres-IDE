// Run with: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { explainPrompt } from '../src/utils/explain.js'

const tab = { name: 'app.py', language: 'python' }

test('Explain uses a short selection instead of the whole file', () => {
  const text = explainPrompt(tab, 'x = 1')
  assert.match(text, /```python\nx = 1\n```/)
  assert.doesNotMatch(text, /@app\.py/)
})

test('Explain without a selection asks about the whole file', () => {
  assert.equal(explainPrompt(tab, ''), 'Explain this file step by step: @app.py')
  assert.equal(explainPrompt(tab, '   \n'), 'Explain this file step by step: @app.py')
})
