// Run with: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderMarkdown } from '../src/utils/markdown.js'

const TABLE = `What you can do:

| Goal | How |
|------|-----|
| **Scan** | Open \`main.py\` |
| Inspect | Ask about a file |

Done.`

test('AI tables are shown as tables (C6)', () => {
  const html = renderMarkdown(TABLE)
  assert.match(html, /<table/)
  assert.match(html, /<th[^>]*>Goal<\/th><th[^>]*>How<\/th>/)
  assert.match(html, /<td[^>]*><strong[^>]*>Scan<\/strong><\/td><td[^>]*>Open <code[^>]*>main\.py<\/code><\/td>/)
  assert.equal((html.match(/<tr>/g) || []).length, 3)
  assert.doesNotMatch(html, /\|------\|/)
  assert.doesNotMatch(html.slice(html.indexOf('<table'), html.indexOf('</table>')), /<br\/>/)
  assert.match(html, /Done\./)
})

test('text with a pipe that is not a table stays text', () => {
  assert.doesNotMatch(renderMarkdown('a | b\nc | d'), /<table/)
  assert.doesNotMatch(renderMarkdown('| only one row |'), /<table/)
})

test('table cells cannot add HTML', () => {
  const html = renderMarkdown('| a |\n|---|\n| <img src=x onerror=alert(1)> |')
  assert.match(html, /&lt;img/)
  assert.doesNotMatch(html, /<img/)
})
