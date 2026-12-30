/**
 * Small Markdown renderer for AI answers. Everything is escaped first, so AI text can never add
 * its own HTML. It understands the shapes the AI is asked to use: headings, numbered and bullet
 * lists, code blocks with a language, tables, quotes and separators. Classes start with md- and
 * are styled in index.css, so answers follow the theme.
 */
const escapeHtml = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
const isTableRule = (line) => /^\|?[ \t:|-]*-[ \t:|-]*\|?[ \t]*$/.test(line) && line.includes('-') && line.includes('|')
const isTableRow = (line) => /^\|.*\|[ \t]*$/.test(line)

/** Bold, italic, inline code and safe links inside one line (already escaped) */
function inline(text) {
  const code = []
  const keep = (html) => `\u0000${code.push(html) - 1}\u0000`
  return text
    .replace(/`([^`\n]+)`/g, (_, body) => keep(`<code class="md-code">${body}</code>`))
    .replace(/\*\*(.+?)\*\*/g, '<strong class="md-strong">$1</strong>')
    .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1<em>$2</em>')
    // Links: web and mail addresses only, never javascript: or file:
    .replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/gi, '<a href="$2" rel="noreferrer" target="_blank" class="md-link">$1</a>')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => code[i])
}

function renderTable(rows) {
  const [head, , ...body] = rows
  // Models write line breaks in table cells as <br>. Text is already escaped, so only that exact tag comes back.
  const cell = (c) => inline(c).replace(/&lt;br\s*\/?&gt;/gi, '<br/>')
  const heads = cells(head).map(cell)
  // In a narrow panel each row becomes a small card; data-label names the column there.
  // The header is already escaped, tags are removed, so it is safe inside the attribute.
  const label = (i) => (heads[i] || '').replace(/<[^>]*>/g, ' ').replace(/"/g, '&quot;').trim()
  const th = heads.map((h) => `<th class="md-th">${h}</th>`).join('')
  const trs = body.map((r) => `<tr>${cells(r).map((c, i) => `<td class="md-td" data-label="${label(i)}">${cell(c)}</td>`).join('')}</tr>`).join('')
  return `<div class="md-table-wrap"><table class="md-table"><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table></div>`
}

function codeBlock(lang, body) {
  const label = lang ? `<span class="md-pre-lang">${lang}</span>` : ''
  return `<div class="md-pre">${label}<button type="button" class="md-copy" data-copy-code>Copy</button><pre><code>${body}</code></pre></div>`
}

export function renderMarkdown(text) {
  if (!text) return ''
  const lines = escapeHtml(String(text).replace(/\u0000/g, '').replace(/\r\n/g, '\n')).split('\n')
  const out = []
  let para = []
  const flushPara = () => {
    if (para.length) out.push(`<p class="md-p">${para.map(inline).join('<br/>')}</p>`)
    para = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    // Code block; an unclosed one (an answer still being written) runs to the end
    const fence = line.match(/^\s*```\s*([\w+#.-]*)\s*$/)
    if (fence) {
      flushPara()
      const body = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++])
      out.push(codeBlock(fence[1], body.join('\n')))
      continue
    }

    // Thinking notes some models write
    const think = line.match(/^&lt;(think|scratchpad)&gt;(.*)$/)
    if (think) {
      flushPara()
      const body = [think[2]]
      while (i + 1 < lines.length && !body[body.length - 1].includes(`&lt;/${think[1]}&gt;`)) body.push(lines[++i])
      const inner = body.join('\n').replace(new RegExp(`&lt;/${think[1]}&gt;.*$`), '')
      out.push(`<details class="md-think"><summary>How the AI worked it out</summary><div>${inner}</div></details>`)
      continue
    }

    if (!line.trim()) { flushPara(); continue }

    // Headings
    const heading = line.match(/^(#{1,4})\s+(.+)$/)
    if (heading) {
      flushPara()
      const level = Math.min(heading[1].length + 1, 4) // # -> h2: the panel already has the h1
      out.push(`<h${level} class="md-h md-h${level}">${inline(heading[2])}</h${level}>`)
      continue
    }

    // Separator
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); out.push('<hr class="md-hr"/>'); continue }

    // Table: a header row, a |---| row and body rows
    if (isTableRow(line) && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      flushPara()
      const rows = [line, lines[++i]]
      while (i + 1 < lines.length && isTableRow(lines[i + 1])) rows.push(lines[++i])
      out.push(renderTable(rows))
      continue
    }

    // Quote, for notes and warnings
    if (/^&gt;\s?/.test(line)) {
      flushPara()
      const body = []
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) body.push(inline(lines[i++].replace(/^&gt;\s?/, '')))
      i--
      out.push(`<blockquote class="md-quote">${body.join('<br/>')}</blockquote>`)
      continue
    }

    // Lists: numbered keep their numbers; an indented line continues the item
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/)
    if (item) {
      flushPara()
      const ordered = /\d/.test(item[2])
      const items = []
      const start = ordered ? parseInt(item[2], 10) : 1
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.+)$/)
        if (m && /\d/.test(m[2]) === ordered) {
          const nested = m[1].length >= 2
          items.push(`<li class="${nested ? 'md-li md-li-nested' : 'md-li'}">${inline(m[3])}</li>`)
          i++
        } else if (lines[i] && /^\s{2,}\S/.test(lines[i]) && items.length) {
          items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, `<br/>${inline(lines[i].trim())}</li>`)
          i++
        } else break
      }
      i--
      out.push(ordered ? `<ol class="md-ol"${start !== 1 ? ` start="${start}"` : ''}>${items.join('')}</ol>` : `<ul class="md-ul">${items.join('')}</ul>`)
      continue
    }

    para.push(line)
  }
  flushPara()
  return out.join('')
}
