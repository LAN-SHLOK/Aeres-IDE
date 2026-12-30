import { useCallback, useState } from 'react'
import { useStore } from '../../store.js'
import { detectLanguage } from '../../utils/langDetect.js'
import { errorText, reportError } from '../../utils/fileActions.js'

export default function SearchPanel() {
  const rootPath = useStore((s) => s.rootPath)
  const openTab = useStore((s) => s.openTab)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [message, setMessage] = useState('')
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(null) // the search the results belong to
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [useRegex, setUseRegex] = useState(false)

  const handleSearch = useCallback(async () => {
    if (!query.trim() || !rootPath) return
    const e = window.electron
    if (!e) return
    setSearching(true)
    try {
      const data = await e.fs.searchInProject({ 
        rootPath, 
        query: query.trim(), 
        matchCase: caseSensitive,
        useRegex 
      })
      setResults(data.results || [])
      setSearched(query.trim())
      setMessage(data.error ? `Search failed: ${data.error}` : data.truncated ? 'Only the first 5000 results are shown. Use a longer search text.' : '')
    } catch (err) {
      setResults([])
      setSearched(query.trim())
      setMessage(`Search failed: ${errorText(err)}`)
    } finally {
      setSearching(false)
    }
  }, [query, rootPath, caseSensitive, useRegex])

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') handleSearch()
  }

  const handleResultClick = useCallback(
    async (result) => {
      const e = window.electron
      if (!e) return
      try {
        const content = await e.fs.readFile(result.file)
        const name = result.file.split(/[/\\]/).pop()
        const lang = detectLanguage(name)
        openTab({
          path: result.file,
          name,
          language: lang,
          content,
          line: result.line
        })
      } catch (err) {
        reportError(`${result.file.split(/[/\\]/).pop()} cannot be opened in the editor: ${errorText(err)}`) // UI-33
      }
    },
    [openTab]
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center border-b border-aeres-border px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-aeres-muted">Search</span>
      </div>
      <div className="p-2">
        <div className="flex gap-1">
          <input
            type="text"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setMessage('') }}
            onKeyDown={handleKeyDown}
            placeholder="Search in files…"
            className="flex-1 rounded-md border border-aeres-border bg-aeres-bg px-2 py-1 text-xs text-aeres-text placeholder:text-aeres-muted focus:border-aeres-violet focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setCaseSensitive(!caseSensitive)}
            className={`rounded px-1.5 py-1 text-[11px] font-mono transition ${caseSensitive ? 'bg-aeres-violet/20 text-aeres-violet' : 'text-aeres-muted hover:text-aeres-text'}`}
            title="Match Case"
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setUseRegex(!useRegex)}
            className={`rounded px-1.5 py-1 text-[11px] font-mono transition ${useRegex ? 'bg-aeres-violet/20 text-aeres-violet' : 'text-aeres-muted hover:text-aeres-text'}`}
            title="Use Regular Expression"
          >
            .*
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {searching && (
          <div className="flex flex-col gap-2 p-3">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="flex flex-col gap-1.5 opacity-50">
                <div className="h-2 w-1/3 rounded bg-slate-700/50 animate-pulse" style={{ animationDelay: `${i * 100}ms` }} />
                <div className="h-3 w-3/4 rounded bg-slate-700/50 animate-pulse" style={{ animationDelay: `${i * 100}ms` }} />
              </div>
            ))}
          </div>
        )}
        {!searching && query.trim() && searched !== query.trim() && !message && (
          <div className="px-3 py-2 text-xs text-aeres-muted">Press Enter to search</div>
        )}
        {!searching && results.length === 0 && query.trim() && searched === query.trim() && !message && (
          <div className="px-3 py-2 text-xs text-aeres-muted">No results</div>
        )}
        {message && <div className="px-3 py-2 text-xs text-amber-400">{message}</div>}
        {results.map((r, i) => (
          <div
            key={i}
            onClick={() => handleResultClick(r)}
            className="cursor-pointer border-b border-aeres-border/50 px-3 py-1.5 transition hover:bg-white/5"
          >
            <div className="truncate text-[11px] text-aeres-muted">
              {r.file.split(/[/\\]/).slice(-2).join('/')}:{r.line}
            </div>
            <div className="truncate text-xs text-aeres-text">{r.text}</div>
          </div>
        ))}
      </div>
    </div>
  )
}
