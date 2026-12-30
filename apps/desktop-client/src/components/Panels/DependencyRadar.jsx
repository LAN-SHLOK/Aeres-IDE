import React, { useEffect, useRef, useState } from 'react'
import * as d3 from 'd3'
import { AlertOctagon, AlertTriangle, PackageSearch, CheckCircle2, HelpCircle, Brain, Terminal, SearchX, RefreshCw } from 'lucide-react'
import { useStore } from '../../store.js'
import { openTerminal } from '../../utils/terminalActions.js'

const STATUS_COLORS = {
  critical: { bg: '#ef4444', label: 'Security problem', icon: <AlertOctagon size={10} /> },
  notfound: { bg: '#ec4899', label: 'Package not found', icon: <SearchX size={10} /> },
  abandoned: { bg: '#f59e0b', label: 'Deprecated', icon: <AlertTriangle size={10} /> },
  outdated: { bg: '#3b82f6', label: 'Update Available', icon: <PackageSearch size={10} /> },
  healthy: { bg: '#22c55e', label: 'Healthy', icon: <CheckCircle2 size={10} /> },
  unknown: { bg: '#6b7280', label: 'Not checked', icon: <HelpCircle size={10} /> },
}

const VERSION_SOURCES = {
  'installed': 'Installed',
  'lock file': 'From lock file',
  'not installed': 'Not installed',
  'go.mod': 'From go.mod',
}

const ECOSYSTEMS = { npm: 'npm', pypi: 'PyPI', cargo: 'crates.io', go: 'Go' }
const allPackages = (data) => Object.keys(ECOSYSTEMS).flatMap((name) => data?.[name] || [])

const NEEDS_UPDATE = ['critical', 'abandoned', 'outdated']
const depKey = (dep) => `${dep.ecosystem}:${dep.name}@${dep.current}`

// Lines that import the package, also a part of it such as "lodash/get" or "yaml.loader"
function usageSearch(dep) {
  const names = (dep.importNames || [dep.name]).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  if (dep.ecosystem === 'cargo') return { query: `\\b(?:${names})::|\\b(?:use|extern\\s+crate)\\s+(?:${names})\\b`, files: /\.rs$/i }
  if (dep.ecosystem === 'go') return { query: `^\\s*(?:import\\s+)?(?:[\\w.]+\\s+)?"(?:${names})(?:/[^"]*)?"`, files: /\.go$/i }
  return dep.ecosystem === 'pypi'
    ? { query: `^\\s*(?:from\\s+(?:${names})\\b|import\\s+(?:[\\w. ]+,\\s*)*(?:${names})\\b)`, files: /\.(py|pyw|ipynb)$/i }
    : { query: `(?:import|require|from)\\b.*['"](?:${names})(?:/[^'"]*)?['"]`, files: /\.([cm]?[jt]sx?|vue|svelte|astro)$/i }
}

function DepDetailPanel({ dep, onClose }) {
  const setBatchState = useStore(s => s.setBatchModernizeState)
  const [usages, setUsages] = useState([])
  const [searchingUsages, setSearchingUsages] = useState(false)
  const [migrationNotes, setMigrationNotes] = useState('')
  const [breakingChanges, setBreakingChanges] = useState([])
  const [notesMessage, setNotesMessage] = useState('')
  const [fetchingNotes, setFetchingNotes] = useState(false)

  const statusInfo = dep ? (STATUS_COLORS[dep.status] || STATUS_COLORS.unknown) : STATUS_COLORS.unknown;

  const handleOpenFile = async (fileMatch) => {
    try {
      const content = await window.electron.fs.readFile(fileMatch.file)
      useStore.getState().openTab({
        path: fileMatch.file,
        name: fileMatch.file.split(/[\\/]/).pop(),
        content: content,
        line: fileMatch.lines[0],
        highlightLines: fileMatch.lines
      })
      useStore.getState().setActiveSidebarTab('files')
    } catch (err) {
      console.error('Failed to open file:', err)
    }
  }

  useEffect(() => {
    if (!dep || !window.electron || !window.electron.radar || !NEEDS_UPDATE.includes(dep.status)) return
    
    // Reset state
    setMigrationNotes('')
    setBreakingChanges([])
    setNotesMessage('')

    let isMounted = true
    setFetchingNotes(true)
    
    const cacheKey = depKey(dep)
    if (window._radarNotesCache && window._radarNotesCache[cacheKey]) {
      const cached = window._radarNotesCache[cacheKey]
      setMigrationNotes(cached.migrationNotes || '')
      setBreakingChanges(cached.breakingChanges || [])
      setFetchingNotes(false)
      return
    }
    
    window.electron.radar.getNotes({
      repo_url: dep.repoUrl || '',
      current: dep.current,
      latest: dep.latest,
      name: dep.name
    }).then((res) => {
      if (!isMounted) return
      if (res && !res.error) {
        if (!window._radarNotesCache) window._radarNotesCache = {}
        window._radarNotesCache[cacheKey] = {
          migrationNotes: res.migrationNotes,
          breakingChanges: res.breakingChanges
        }
        setMigrationNotes(res.migrationNotes || '')
        setBreakingChanges(res.breakingChanges || [])
        if (!res.migrationNotes) setNotesMessage('No release notes were found for this package.')
      } else {
        setNotesMessage(res?.error || 'The release notes could not be loaded.')
      }
      setFetchingNotes(false)
    }).catch(err => {
      if (!isMounted) return
      setNotesMessage(err.message)
      setFetchingNotes(false)
    })
    
    return () => { isMounted = false }
  }, [dep])

  useEffect(() => {
    if (!dep || !window.electron || !window.electron.fs) return
    let isMounted = true
    setSearchingUsages(true)
    setUsages([])
    
    const cacheKey = depKey(dep)
    if (window._radarUsagesCache && window._radarUsagesCache[cacheKey]) {
      setUsages(window._radarUsagesCache[cacheKey])
      setSearchingUsages(false)
      return
    }
    
    const { query, files } = usageSearch(dep)
    window.electron.fs.searchInProject({
      rootPath: useStore.getState().rootPath,
      query,
      useRegex: true
    }).then((res) => {
      if (!isMounted) return
      const grouped = {}
      ;(res?.results || []).forEach(r => {
        if (!grouped[r.file]) grouped[r.file] = []
        // Avoid duplicate lines if multiple matches on same line
        if (!grouped[r.file].includes(r.line)) grouped[r.file].push(r.line)
      })
      const groupedArray = Object.keys(grouped)
        .filter(f => files.test(f))
        .map(f => ({ file: f, lines: grouped[f] }))
      // Sort by number of usages
      groupedArray.sort((a, b) => b.lines.length - a.lines.length)
      
      if (!window._radarUsagesCache) window._radarUsagesCache = {}
      window._radarUsagesCache[cacheKey] = groupedArray
      
      setUsages(groupedArray)
      setSearchingUsages(false)
    }).catch(err => {
      console.error('Error finding usages:', err)
      if (isMounted) setSearchingUsages(false)
    })

    return () => { isMounted = false }
  }, [dep])

  if (!dep) return null;

  return (
    <div className="border-t border-slate-800 bg-slate-950/95 overflow-y-auto max-h-[75%] animate-in slide-in-from-bottom-2 duration-200">
      {/* Header */}
      <div className="flex justify-between items-start p-3 border-b border-slate-800/50">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[11px]">{statusInfo.icon}</span>
            <h4 className="text-xs font-bold text-white truncate">{dep.name}</h4>
            <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold uppercase tracking-wider ${
              dep.status === 'critical' ? 'bg-red-500/20 text-red-400' :
              dep.status === 'abandoned' ? 'bg-amber-500/20 text-amber-400' :
              dep.status === 'outdated' ? 'bg-blue-500/20 text-blue-400' :
              dep.status === 'notfound' ? 'bg-pink-500/20 text-pink-400' :
              dep.status === 'unknown' ? 'bg-slate-500/20 text-slate-400' :
              'bg-green-500/20 text-green-400'
            }`}>{statusInfo.label}</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">{ECOSYSTEMS[dep.ecosystem]} • <Versions dep={dep} /></p>
        </div>
        <button aria-label="Close" title="Close" onClick={onClose} className="text-slate-500 hover:text-white p-1">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>

      {/* Summary */}
      {dep.summary && (
        <div className="px-3 py-2 border-b border-slate-800/30">
          <p className="text-[11px] text-slate-400 italic">{dep.summary}</p>
        </div>
      )}

      {(dep.note || dep.isStale) && (
        <div className="mx-3 mt-2 p-2 text-[11px] text-slate-300 bg-slate-900/60 border border-slate-700/40 rounded">
          {dep.note || `No new version for ${Math.floor(dep.daysSincePublish / 365)} years. It may still work well, but problems may not be fixed.`}
        </div>
      )}

      {/* Deprecation Warning */}
      {dep.deprecated && dep.deprecationMsg && (
        <div className="mx-3 mt-2 p-2 bg-amber-950/30 border border-amber-500/20 rounded">
          <div className="text-[11px] font-bold text-amber-400 uppercase mb-1 flex items-center gap-1">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            Deprecated
          </div>
          <p className="text-[11px] text-amber-200/80">{dep.deprecationMsg}</p>
        </div>
      )}

      {dep.securityCheckFailed && (
        <div className="mx-3 mt-2 p-2 text-[11px] text-amber-200/80 bg-amber-950/30 border border-amber-500/20 rounded">
          The security check failed, so this package may have known problems. Check your internet connection and scan again.
        </div>
      )}

      {/* CVEs */}
      {dep.cves?.length > 0 && (
        <div className="mx-3 mt-2">
          <div className="text-[11px] font-bold text-red-400 uppercase mb-1">{dep.cves.length} known vulnerabilities in {dep.current}</div>
          {dep.cves.slice(0, 10).map(c => (
            <div key={c.id} className="text-[11px] text-red-200/80 bg-red-900/20 p-1.5 mb-1 border border-red-900/30 rounded">
              <b>{c.id}</b>{c.summary && `: ${c.summary}`}
            </div>
          ))}
          {dep.cves.length > 10 && <div className="text-[11px] text-slate-400">and {dep.cves.length - 10} more</div>}
        </div>
      )}

      {/* Breaking Changes - Auto-fetched */}
      {(fetchingNotes || breakingChanges.length > 0) && (
        <div className="mx-3 mt-2">
          <div className="text-[11px] font-bold text-orange-400 uppercase mb-1 flex items-center gap-1">
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
            Breaking changes
          </div>
          {fetchingNotes ? (
            <div className="text-[11px] text-slate-500 italic py-1 animate-pulse">Looking for breaking changes...</div>
          ) : (
            breakingChanges.map((bc, i) => (
              <div key={i} className="text-[11px] text-orange-200/80 bg-orange-950/20 p-1.5 mb-1 border border-orange-900/30 rounded">
                {bc}
              </div>
            ))
          )}
        </div>
      )}

      {/* Migration Notes - Auto-fetched from GitHub */}
      {(fetchingNotes || migrationNotes) && (
        <div className="mx-3 mt-2">
          <div className="text-[11px] font-bold text-[#7C3AED] uppercase mb-1 flex items-center gap-1">
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
            What changed
          </div>
          {fetchingNotes ? (
            <div className="text-[11px] text-slate-500 italic py-1 animate-pulse">Loading the release notes...</div>
          ) : (
            <div className="text-[11px] text-slate-300 bg-slate-900/60 p-2 border border-slate-700/30 rounded whitespace-pre-wrap break-words max-h-40 overflow-y-auto font-mono leading-relaxed">
              {migrationNotes}
            </div>
          )}
        </div>
      )}

      {notesMessage && <div className="mx-3 mt-2 text-[11px] text-slate-400">{notesMessage}</div>}

      {/* Stats Grid */}
      <div className="grid grid-cols-3 gap-1.5 mx-3 mt-2">
        <div className="p-1.5 bg-slate-900/40 rounded border border-slate-800/50">
          <div className="text-[10px] text-slate-600 uppercase">License</div>
          <div className="text-[11px] text-slate-300 font-bold truncate">{dep.license || 'Unknown'}</div>
        </div>
        <div className="p-1.5 bg-slate-900/40 rounded border border-slate-800/50">
          <div className="text-[10px] text-slate-600 uppercase">Checked version</div>
          <div className="text-[11px] text-slate-300 font-bold">{VERSION_SOURCES[dep.source] || 'None'}</div>
        </div>
        <div className="p-1.5 bg-slate-900/40 rounded border border-slate-800/50">
          <div className="text-[10px] text-slate-600 uppercase">Last Publish</div>
          <div className="text-[11px] text-slate-300 font-bold">
            {dep.daysSincePublish ? `${dep.daysSincePublish}d ago` : 'N/A'}
          </div>
        </div>
      </div>

      {/* Links - Auto-resolved */}
      <div className="flex flex-wrap gap-1.5 mx-3 mt-2 mb-3">
        {dep.changelogUrl && (
          <a href={dep.changelogUrl} target="_blank" rel="noopener"
            className="flex items-center gap-1 px-2 py-1 bg-slate-800/60 border border-slate-700/40 rounded text-[11px] text-slate-400 hover:text-white hover:bg-slate-700/60 transition-all"
          >
            <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
            Changelog
          </a>
        )}
        {dep.repoUrl && (
          <a href={dep.repoUrl} target="_blank" rel="noopener"
            className="flex items-center gap-1 px-2 py-1 bg-slate-800/60 border border-slate-700/40 rounded text-[11px] text-slate-400 hover:text-white hover:bg-slate-700/60 transition-all"
          >
            <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"/></svg>
            Repository
          </a>
        )}
        {dep.docsUrl && (
          <a href={dep.docsUrl} target="_blank" rel="noopener"
            className="flex items-center gap-1 px-2 py-1 bg-slate-800/60 border border-slate-700/40 rounded text-[11px] text-slate-400 hover:text-white hover:bg-slate-700/60 transition-all"
          >
            <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
            Docs
          </a>
        )}
        {dep.homepage && !dep.homepage.includes('github.com') && (
          <a href={dep.homepage} target="_blank" rel="noopener"
            className="flex items-center gap-1 px-2 py-1 bg-slate-800/60 border border-slate-700/40 rounded text-[11px] text-slate-400 hover:text-white hover:bg-slate-700/60 transition-all"
          >
            <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/></svg>
            Homepage
          </a>
        )}
      </div>

      {/* Codebase Usages */}
      {dep.status !== 'healthy' && (
        <div className="mx-3 mt-1 mb-3 p-2 bg-slate-900/50 border border-slate-700/50 rounded-lg">
          <div className="text-[11px] font-bold text-slate-300 uppercase mb-1.5 flex items-center gap-1">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
            Codebase Usages
          </div>
          
          {searchingUsages ? (
            <div className="text-[11px] text-slate-500 py-1 italic animate-pulse">Scanning project for package references...</div>
          ) : usages.length === 0 ? (
            <div className="text-[11px] text-slate-500 py-1 italic">No active codebase usages found for '{dep.name}'.</div>
          ) : (
            <div className="space-y-1.5 mt-1">
              <div className="text-[11px] text-slate-400 mb-1">Found in {usages.length} file(s):</div>
              <div className="flex flex-col gap-1 max-h-40 overflow-y-auto pr-1">
                {usages.map((u) => {
                  const baseName = u.file.split(/[\\/]/).pop()
                  return (
                    <div 
                      key={u.file} 
                      onClick={() => handleOpenFile(u)}
                      className="group flex justify-between items-center bg-slate-950/50 p-1.5 rounded border border-slate-800/60 text-[11px] hover:bg-slate-800/60 hover:border-slate-600/60 cursor-pointer transition-colors"
                    >
                      <span className="text-slate-300 truncate font-mono flex-1 group-hover:text-white" title={u.file}>{baseName}</span>
                      <span className="text-slate-500 font-mono ml-2 text-[10px] bg-slate-900 px-1 rounded border border-slate-800 flex-shrink-0 group-hover:bg-slate-800 group-hover:border-slate-600 group-hover:text-slate-300">
                        Line: {u.lines.slice(0, 3).join(', ')}{u.lines.length > 3 ? ', ...' : ''}
                      </span>
                    </div>
                  )
                })}
              </div>
              
              {dep.deprecated && usages.length > 0 && (
                <button
                  onClick={() => {
                    const files = usages.map(u => ({
                      path: u.file,
                      originalCode: '',
                      fixedCode: '',
                      status: 'pending'
                    }))
                    setBatchState({ depName: dep.name, files, currentIndex: 0 })
                    useStore.getState().setActiveSidebarTab('files')
                  }}
                  className="w-full mt-2 py-1.5 bg-aeres-violet text-white text-[11px] font-bold rounded shadow-md hover:bg-aeres-violet/80 transition-colors flex items-center justify-center gap-1.5"
                >
                  <Brain size={12} /> Modernize All Usages
                </button>
              )}
            </div>
          )}
        </div>
      )}



      {/* Update Buttons */}
      {NEEDS_UPDATE.includes(dep.status) && dep.updateCommand && dep.current !== dep.latest && (
      <div className="px-3 pb-3 flex flex-col gap-1.5">
        <button
          onClick={() => openTerminal({ name: `Update: ${dep.name}`, cwd: dep.updateFolder, command: dep.updateCommand })}
          className="w-full py-1.5 bg-[#7C3AED] text-white text-[11px] font-bold rounded border border-[#7C3AED] hover:bg-[#7C3AED]/80 transition-colors flex items-center justify-center gap-1 shadow-md shadow-[#7C3AED]/20 active:scale-[0.98]"
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
          <Terminal size={10} /> Install Update (Run in Terminal)
        </button>
        <button
          onClick={() => {
            navigator.clipboard.writeText(dep.updateCommand)
            const store = useStore.getState();
            store.appendOutputLog('success', 'Terminal update command copied to clipboard!');
            store.setActiveSidebarTab('output');
          }}
          className="w-full py-1 bg-slate-800 text-slate-300 text-[11px] font-bold rounded border border-slate-700 hover:bg-slate-700 transition-colors flex items-center justify-center gap-1"
        >
          Copy Terminal Command
        </button>
        {dep.ecosystem === 'pypi' && dep.spec && (
          <p className="text-[11px] text-slate-500">Afterwards, also change “{dep.name}{dep.spec}” in your requirements file.</p>
        )}
      </div>
      )}
    </div>
  )
}

function Versions({ dep }) {
  if (!dep.current) return dep.spec || 'No version'
  if (!dep.latest || dep.current === dep.latest) return dep.current
  return `${dep.current} → ${dep.latest}`
}

function ListView({ deps, onSelect, selectedDep }) {
  const grouped = {
    critical: deps.filter(d => d.status === 'critical'),
    notfound: deps.filter(d => d.status === 'notfound'),
    abandoned: deps.filter(d => d.status === 'abandoned'),
    outdated: deps.filter(d => d.status === 'outdated'),
    healthy: deps.filter(d => d.status === 'healthy'),
    unknown: deps.filter(d => d.status === 'unknown'),
  }

  return (
    <div className="overflow-y-auto flex-1">
      {Object.entries(grouped).map(([status, items]) => {
        if (items.length === 0) return null
        const info = STATUS_COLORS[status]
        return (
          <div key={status}>
            <div className="sticky top-0 px-3 py-1 bg-slate-950/90 backdrop-blur text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-800/30 flex items-center gap-1.5">
              <span>{info.icon}</span>
              <span>{info.label}</span>
              <span className="ml-auto text-slate-600">{items.length}</span>
            </div>
            {items.map(dep => (
              <button
                key={depKey(dep) + dep.status}
                onClick={() => onSelect(dep)}
                className={`w-full text-left px-3 py-1.5 flex items-center gap-2 hover:bg-slate-800/40 transition-colors border-b border-slate-800/20 ${
                  selectedDep && depKey(selectedDep) === depKey(dep) ? 'bg-slate-800/60' : ''
                }`}
              >
                <div className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: info.bg }} />
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] text-slate-300 font-medium truncate">{dep.name}</div>
                  <div className="text-[11px] text-slate-500"><Versions dep={dep} /></div>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  {dep.securityCheckFailed && <span className="text-[10px] text-amber-500">NOT CHECKED</span>}
                  {dep.deprecated && <span className="text-[10px] text-amber-500">DEP</span>}
                  {dep.cves?.length > 0 && <span className="text-[10px] text-red-500">{dep.cves.length} CVE</span>}
                  <span className="text-[11px] text-slate-600">{dep.ecosystem}</span>
                </div>
              </button>
            ))}
          </div>
        )
      })}
    </div>
  )
}

// The migration guides that the app reads every month for the AI and for "What changed"
function GuidesFooter() {
  const [scan, setScan] = useState(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let timer = null
    let closed = false
    const load = async () => {
      const res = await window.electron?.radar?.docsScan().catch(() => null)
      if (closed) return
      if (res && !res.error) setScan(res)
      timer = setTimeout(load, res?.running ? 2000 : 60000)
    }
    load()
    return () => { closed = true; clearTimeout(timer) }
  }, [scan?.running])

  if (!scan) return null
  const failed = scan.guides.filter(g => g.error)
  return (
    <div className="px-3 py-1.5 text-[11px] text-slate-400 bg-slate-950/60 border-t border-slate-800/30">
      <div className="flex items-center gap-2">
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex-1 min-w-0 text-left hover:text-white">
          {scan.running
            ? `Reading migration guides: ${scan.done} of ${scan.total}`
            : `Migration guides: ${scan.ready} of ${scan.guides.length} ready${scan.lastScan ? `, checked ${new Date(scan.lastScan * 1000).toLocaleDateString()}` : ''}`}
        </button>
        <button
          disabled={scan.running}
          onClick={async () => {
            const res = await window.electron.radar.startDocsScan().catch(() => null)
            if (res?.started) setScan({ ...scan, running: true, done: 0, total: scan.guides.length })
          }}
          className="flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-700 hover:text-white disabled:opacity-40"
        >
          <RefreshCw size={10} className={scan.running ? 'animate-spin' : ''} /> Scan now
        </button>
      </div>
      {open && (
        <div className="mt-1 max-h-32 overflow-y-auto">
          {failed.length === 0 && <p>All guides that were read are fine. Each one is read again every month.</p>}
          {failed.map(g => <p key={g.name} className="truncate" title={g.error}><b>{g.name}</b>: {g.error}{g.updated ? ' (older copy in use)' : ''}</p>)}
        </div>
      )}
    </div>
  )
}

export default function DependencyRadar() {
  const rootPath = useStore((s) => s.rootPath)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [selectedDep, setSelectedDep] = useState(null)
  const scanNumber = useRef(0)
  const [viewMode, setViewMode] = useState('list') // 'list' | 'treemap'
  const [filterStatus, setFilterStatus] = useState('all') // 'all' | 'critical' | 'abandoned' | 'outdated' | 'healthy'
  const [scanError, setScanError] = useState(null)
  const svgRef = useRef(null)

  const scan = async (force = false) => {
    if (!rootPath) return
    
    if (!force && window._radarMainCache && window._radarMainCache.rootPath === rootPath) {
      setData(window._radarMainCache.data)
      return
    }

    const number = ++scanNumber.current // a newer scan makes this one worthless
    setLoading(true)
    setScanError(null)
    try {
      const res = await window.electron.radar.scan({ root_path: rootPath })
      if (number !== scanNumber.current) return
      if (res?.error) {
        setScanError(res.error)
      } else {
        window._radarMainCache = { rootPath, data: res }
        setData(res)
        setSelectedDep(old => old && allPackages(res).find(d => d.ecosystem === old.ecosystem && d.name === old.name) || null)
      }
    } catch (err) {
      console.error('[DependencyRadar] scan error:', err)
      if (number === scanNumber.current) setScanError(err.message || 'The packages could not be checked')
    }
    if (number === scanNumber.current) setLoading(false)
  }

  useEffect(() => { setSelectedDep(null); setData(null); scan() }, [rootPath])

  // Check again only when a file with package versions changed, not after every saved file
  useEffect(() => {
    if (!window.electron?.fs || !rootPath) return
    let timer = null
    const cleanup = window.electron.fs.onChanged(() => {
      window._radarUsagesCache = null
      clearTimeout(timer)
      timer = setTimeout(async () => {
        const res = await window.electron.radar.fingerprint(rootPath).catch(() => null)
        const known = window._radarMainCache?.data?.fingerprint
        if (res?.fingerprint && known && res.fingerprint !== known) scan(true)
      }, 2000)
    })
    return () => { clearTimeout(timer); cleanup?.() }
  }, [rootPath])

  // Treemap rendering
  useEffect(() => {
    if (!data || !svgRef.current || viewMode !== 'treemap') return

    const allDeps = allPackages(data)
    if (allDeps.length === 0) return

    const width = 300
    const height = 400
    const svg = d3.select(svgRef.current)
    svg.selectAll('*').remove()

    // 1. Create a container group for zoom and panning
    const svgGroup = svg.append('g')

    // 2. Set up the zoom behavior
    const zoom = d3.zoom()
      .scaleExtent([0.5, 10])
      .on('zoom', (event) => {
        svgGroup.attr('transform', event.transform)
      })

    svg.call(zoom)
    svg.call(zoom.transform, d3.zoomIdentity)

    const hierarchy = d3.hierarchy({ children: allDeps })
      .sum(d => (d.children ? 0 : 1))
      .sort((a, b) => b.value - a.value)

    const treemap = d3.treemap().size([width, height]).padding(1).round(true)
    treemap(hierarchy)

    // 3. Append to svgGroup instead of svg!
    const cell = svgGroup.selectAll('g')
      .data(hierarchy.leaves())
      .join('g')
      .attr('transform', d => `translate(${d.x0},${d.y0})`)
      .on('click', (event, d) => setSelectedDep(d.data))
      .style('cursor', 'pointer')

    cell.append('rect')
      .attr('width', d => d.x1 - d.x0)
      .attr('height', d => d.y1 - d.y0)
      .attr('fill', d => (STATUS_COLORS[d.data.status] || STATUS_COLORS.unknown).bg)
      .attr('opacity', 0.8)
      .attr('rx', 2)

    cell.append('text')
      .selectAll('tspan')
      .data(d => (d.x1 - d.x0 > 40 && d.y1 - d.y0 > 20) ? [d.data.name] : [])
      .join('tspan')
      .attr('x', 4).attr('y', 13)
      .text(d => d)
      .attr('font-size', '9px')
      .attr('fill', 'white')
      .attr('font-weight', 'bold')
  }, [data, viewMode])

  const allDeps = allPackages(data)
  const counts = {
    critical: allDeps.filter(d => d.status === 'critical').length,
    outdated: allDeps.filter(d => d.status === 'outdated').length,
    abandoned: allDeps.filter(d => d.status === 'abandoned').length,
    healthy: allDeps.filter(d => d.status === 'healthy').length,
  }

  return (
    <div className="relative flex flex-col h-full bg-slate-950/40 overflow-hidden">
      {/* Header */}
      <div className="p-3 border-b border-slate-800/50 flex justify-between items-center">
        <h3 className="text-xs font-bold text-white uppercase tracking-wider">Dependency Radar</h3>
        <div className="flex items-center gap-2">
          {/* View toggle */}
          <div className="flex bg-slate-900/60 rounded border border-slate-700/40 overflow-hidden">
            <button onClick={() => setViewMode('list')}
              className={`px-1.5 py-0.5 text-[10px] font-bold transition ${viewMode === 'list' ? 'bg-[#7C3AED]/20 text-[#7C3AED]' : 'text-slate-500 hover:text-slate-300'}`}
            >LIST</button>
            <button onClick={() => setViewMode('treemap')}
              className={`px-1.5 py-0.5 text-[10px] font-bold transition ${viewMode === 'treemap' ? 'bg-[#7C3AED]/20 text-[#7C3AED]' : 'text-slate-500 hover:text-slate-300'}`}
            >MAP</button>
          </div>
          <button aria-label="Check again" title="Check again" onClick={() => scan(true)} disabled={loading} className="text-slate-500 hover:text-white transition-colors disabled:opacity-30">
            <svg className={loading ? 'animate-spin' : ''} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
          </button>
        </div>
      </div>

      {scanError && (
        <div className="mx-2 my-2 p-3 rounded-lg border border-orange-800/40 bg-orange-950/20 text-orange-400 text-[12px] leading-relaxed">
          <div className="flex gap-2">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="shrink-0 mt-0.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            <div>
              <span className="font-bold block mb-0.5">Scan Failed</span>
              {typeof scanError === 'object' ? JSON.stringify(scanError) : scanError}
            </div>
          </div>
        </div>
      )}

      {/* Stats bar */}
      {data && (
        <div className="flex items-center gap-0 border-b border-slate-800/30 text-[11px]">
          <button 
            onClick={() => setFilterStatus(filterStatus === 'critical' ? 'all' : 'critical')}
            className={`flex-1 flex items-center justify-center gap-1 px-2 py-1.5 border-r border-slate-800/30 transition-colors ${filterStatus === 'critical' ? 'bg-red-900/40 border-b-2 border-b-red-500' : 'hover:bg-slate-900/40 border-b-2 border-b-transparent'}`}
          >
            <div className="w-1.5 h-1.5 rounded-full bg-red-500 shadow-[0_0_4px_#ef4444]" /><span className={`font-bold ${filterStatus === 'critical' ? 'text-red-400' : 'text-slate-400'}`}>{counts.critical} Risk</span>
          </button>
          <button 
            onClick={() => setFilterStatus(filterStatus === 'abandoned' ? 'all' : 'abandoned')}
            className={`flex-1 flex items-center justify-center gap-1 px-2 py-1.5 border-r border-slate-800/30 transition-colors ${filterStatus === 'abandoned' ? 'bg-amber-900/40 border-b-2 border-b-amber-500' : 'hover:bg-slate-900/40 border-b-2 border-b-transparent'}`}
          >
            <div className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-[0_0_4px_#f59e0b]" /><span className={`font-bold ${filterStatus === 'abandoned' ? 'text-amber-400' : 'text-slate-400'}`}>{counts.abandoned} Dep</span>
          </button>
          <button 
            onClick={() => setFilterStatus(filterStatus === 'outdated' ? 'all' : 'outdated')}
            className={`flex-1 flex items-center justify-center gap-1 px-2 py-1.5 border-r border-slate-800/30 transition-colors ${filterStatus === 'outdated' ? 'bg-blue-900/40 border-b-2 border-b-blue-500' : 'hover:bg-slate-900/40 border-b-2 border-b-transparent'}`}
          >
            <div className="w-1.5 h-1.5 rounded-full bg-blue-500 shadow-[0_0_4px_#3b82f6]" /><span className={`font-bold ${filterStatus === 'outdated' ? 'text-blue-400' : 'text-slate-400'}`}>{counts.outdated} Old</span>
          </button>
          <button 
            onClick={() => setFilterStatus(filterStatus === 'healthy' ? 'all' : 'healthy')}
            className={`flex-1 flex items-center justify-center gap-1 px-2 py-1.5 transition-colors ${filterStatus === 'healthy' ? 'bg-green-900/40 border-b-2 border-b-green-500' : 'hover:bg-slate-900/40 border-b-2 border-b-transparent'}`}
          >
            <div className="w-1.5 h-1.5 rounded-full bg-green-500 shadow-[0_0_4px_#22c55e]" /><span className={`font-bold ${filterStatus === 'healthy' ? 'text-green-400' : 'text-slate-400'}`}>{counts.healthy} OK</span>
          </button>
        </div>
      )}

      {/* Main content */}
      {data && allDeps.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-slate-500 text-xs bg-slate-950/40">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mb-3 opacity-20 text-[#7C3AED]">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
          </svg>
          <p className="font-bold text-slate-400 mb-1">No packages found</p>
          <p className="text-[11px] text-slate-500">The radar reads package.json, requirements.txt, pyproject.toml, Cargo.toml and go.mod.</p>
        </div>
      ) : viewMode === 'list' ? (
        <ListView deps={filterStatus === 'all' ? allDeps : allDeps.filter(d => d.status === filterStatus)} onSelect={setSelectedDep} selectedDep={selectedDep} />
      ) : (
        <div className="flex-1 overflow-hidden p-2 relative">
          <svg ref={svgRef} className="w-full h-full" viewBox="0 0 300 400" preserveAspectRatio="xMidYMid meet" />
        </div>
      )}

      {/* Loading overlay */}
      {loading && (
        <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center z-10">
          <div className="w-8 h-8 border-2 border-[#7C3AED] border-t-transparent rounded-full animate-spin mb-4" />
          <p className="text-xs text-white font-bold">Checking your packages...</p>
          <p className="text-[11px] text-slate-400 mt-1">Asking the package sites and OSV.dev</p>
        </div>
      )}

      {/* Detail panel */}
      <DepDetailPanel 
        dep={selectedDep} 
        onClose={() => setSelectedDep(null)} 
      />

      <GuidesFooter />
    </div>
  )
}
