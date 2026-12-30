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

test('organised answers keep their shape: headings, numbered steps, code with a language', () => {
  const html = renderMarkdown('Short answer first.\n\n### Steps\n1. Open the file\n2. Run it\n\n```python\nprint("hi")\n```\n\n### In short\nIt works.')
  assert.match(html, /<p class="md-p">Short answer first\.<\/p>/)
  assert.match(html, /<h4 class="md-h md-h4">Steps<\/h4>/)
  assert.match(html, /<ol class="md-ol"><li class="md-li">Open the file<\/li><li class="md-li">Run it<\/li><\/ol>/)
  assert.match(html, /<span class="md-pre-lang">python<\/span>/)
  assert.match(html, /print\(&quot;hi&quot;\)/)
})

test('bullet lists are grouped, numbered lists keep their start number', () => {
  assert.match(renderMarkdown('- a\n- b'), /<ul class="md-ul"><li class="md-li">a<\/li><li class="md-li">b<\/li><\/ul>/)
  assert.match(renderMarkdown('3. c\n4. d'), /<ol class="md-ol" start="3">/)
})

test('an answer still being written shows its open code block', () => {
  const html = renderMarkdown('Here:\n```js\nconst a = 1')
  assert.match(html, /<pre><code>const a = 1<\/code><\/pre>/)
})

test('no HTML gets through anywhere, links only to web and mail', () => {
  const html = renderMarkdown('### <script>x</script>\n- <img src=x onerror=1>\n[a](javascript:alert(1)) [b](https://ok.example)')
  assert.doesNotMatch(html, /<script|<img|href="javascript/)
  assert.match(html, /href="https:\/\/ok\.example"/)
})

test('line breaks written as br in table cells become real breaks, other tags stay text', () => {
  const html = renderMarkdown('| a | b |\n|---|---|\n| one<br>two | <br/><script>x</script> |')
  assert.match(html, /one<br\/>two/)
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /&lt;script&gt;/)
})
