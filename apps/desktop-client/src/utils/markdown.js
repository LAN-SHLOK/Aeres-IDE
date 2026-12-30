/** Small Markdown renderer. Everything is escaped first, so AI text can never add its own HTML. */
const escapeHtml = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const TABLE = /^\|.*\|[ \t]*\n\|[ \t:|-]*-[ \t:|-]*\|[ \t]*\n(?:\|.*\|[ \t]*(?:\n|$))*/gm

const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())

function renderTable(block) {
  const [head, , ...body] = block.trim().split('\n')
  const th = cells(head).map((c) => `<th class="border border-slate-700/60 px-2 py-1 text-left font-bold text-white">${c}</th>`).join('')
  const rows = body.map((r) => `<tr>${cells(r).map((c) => `<td class="border border-slate-700/60 px-2 py-1 align-top">${c}</td>`).join('')}</tr>`).join('')
  const end = block.endsWith('\n') ? '\n' : ''
  return `<div class="overflow-x-auto my-2"><table class="border-collapse text-[11px]"><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table></div>${end}`
}

export function renderMarkdown(text) {
  if (!text) return ''
  // Code is set aside so that * and # inside it stay as they are
  const code = []
  const keep = (html) => `\u0000${code.push(html) - 1}\u0000`

  return escapeHtml(String(text).replace(/\u0000/g, ''))
    // Code blocks
    .replace(/```([\w+-]*)\n([\s\S]*?)```/g, (_, lang, body) => keep(`<pre class="bg-slate-900/80 border border-slate-700/40 rounded-md p-3 my-2 overflow-x-auto"><code class="text-[12px] leading-relaxed font-mono text-slate-300">${body}</code></pre>`))
    // Inline code
    .replace(/`([^`\n]+)`/g, (_, body) => keep(`<code class="bg-slate-800 text-purple-400 px-1.5 py-0.5 rounded text-[12px] font-mono">${body}</code>`))
    // Tables: a header row, a |---| row and body rows. Written as one line, so the line
    // breaks below do not end up inside the table, and bold/italic still apply in cells
    .replace(TABLE, renderTable)
    // Think / Scratchpad (Internal Monologue) - handles unclosed tags during streaming
    .replace(/&lt;(?:think|scratchpad)&gt;([\s\S]*?)(?:&lt;\/(?:think|scratchpad)&gt;|$)/g, '<details open class="my-2 border border-slate-700/50 rounded-lg bg-slate-900/40 overflow-hidden"><summary class="cursor-pointer px-3 py-1.5 text-[11px] font-semibold text-slate-400 bg-slate-800/30 hover:bg-slate-800/50 flex items-center gap-1.5"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>AI is thinking...</summary><div class="p-3 text-[11px] font-mono text-slate-500 whitespace-pre-wrap">$1</div></details>')
    // Bold
    .replace(/\*\*(.+?)\*\*/g, '<strong class="font-bold text-white">$1</strong>')
    // Italic
    .replace(/\*(.+?)\*/g, '<em class="italic text-slate-400">$1</em>')
    // Headers
    .replace(/^### (.+)$/gm, '<h3 class="text-xs font-bold text-white mb-1 mt-2">$1</h3>')
    .replace(/^## (.+)$/gm, '<h2 class="text-[13px] font-bold text-white mb-1.5 mt-2">$1</h2>')
    .replace(/^# (.+)$/gm, '<h1 class="text-sm font-bold text-white mb-2 mt-3">$1</h1>')
    // Unordered lists
    .replace(/^- (.+)$/gm, '<li class="text-slate-300 ml-3">• $1</li>')
    // Ordered lists
    .replace(/^\d+\. (.+)$/gm, '<li class="text-slate-300 ml-3">$1</li>')
    // Links: web and mail addresses only, never javascript: or file:
    .replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/gi, '<a href="$2" rel="noreferrer" class="text-[#7C3AED] font-bold underline transition-all hover:text-white hover:bg-[#7C3AED]/20 hover:no-underline rounded-sm px-0.5" target="_blank">$1</a>')
    // Paragraphs
    .replace(/\n\n/g, '</p><p class="mb-2">')
    // Line breaks
    .replace(/\n/g, '<br/>')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => code[i])
}
