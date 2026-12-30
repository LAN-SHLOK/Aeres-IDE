import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Cloud, Download, ArrowDownToLine, ArrowUpFromLine, ChevronDown, Copy, LocateFixed, RefreshCw, Tag, Target } from 'lucide-react'
import { layoutGraph } from '../../utils/gitGraph.js'

const ROW = 26
const LANE = 12
const PAGE = 50
// First lane follows the active theme's accent colour
const COLORS = ['var(--aeres-violet)', '#ff8ba7', '#fbbf24', '#34d399', '#60a5fa', '#fb923c']

const laneX = (i) => LANE * (i + 1)

function linePath({ from, to, kind }) {
  const x1 = laneX(from)
  const x2 = laneX(to)
  const [y1, y2] = kind === 'in' ? [0, ROW / 2] : kind === 'out' ? [ROW / 2, ROW] : [0, ROW]
  if (x1 === x2) return `M${x1} ${y1}V${y2}`
  const mid = (y1 + y2) / 2
  return `M${x1} ${y1}C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`
}

function RefBadge({ gitRef, color }) {
  const Icon = gitRef.type === 'remote' ? Cloud : gitRef.type === 'tag' ? Tag : Target
  return (
    <span
      title={gitRef.name}
      className="inline-flex min-w-0 max-w-[110px] shrink-0 items-center gap-1 rounded-full border border-black px-1.5 text-[11px] font-bold leading-4"
      style={{ backgroundColor: color, color: '#1a1325' }}
    >
      <Icon className="h-2.5 w-2.5 shrink-0" strokeWidth={3} />
      {!gitRef.iconOnly && <span className="truncate">{gitRef.name}</span>}
    </span>
  )
}

/** Hide the text of "origin/main" when "main" sits on the same commit. */
function badgesFor(refs) {
  const branches = new Set(refs.filter((r) => r.type === 'branch').map((r) => r.name))
  return refs.map((r) => ({
    ...r,
    iconOnly: r.type === 'remote' && branches.has(r.name.slice(r.name.indexOf('/') + 1)),
  }))
}

function CommitDetails({ rootPath, commit }) {
  const [files, setFiles] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    window.electron.git.commitFiles(rootPath, commit.id)
      .then((res) => !cancelled && setFiles(res))
      .catch((err) => !cancelled && setError(err.message))
    return () => { cancelled = true }
  }, [rootPath, commit.id])

  return (
    <div className="min-w-0 flex-1 py-1.5 pr-3 text-[11px] text-aeres-muted">
      <p className="whitespace-normal break-words text-[12px] font-semibold text-aeres-text">{commit.subject}</p>
      <p className="mt-1">{commit.author}, {new Date(commit.time * 1000).toLocaleString()}</p>
      <button
        type="button"
        title="Copy full commit hash"
        onClick={() => navigator.clipboard.writeText(commit.id)}
        className="mt-1 inline-flex items-center gap-1 font-mono hover:text-aeres-violet"
      >
        <Copy className="h-2.5 w-2.5" /> {commit.id.slice(0, 8)}
      </button>
      {error && <p className="mt-1 text-red-400">{error}</p>}
      {!files && !error && <p className="mt-1">Loading files…</p>}
      {files && (
        <ul className="mt-1 max-h-40 overflow-y-auto">
          {files.length === 0 && <li>No file changes</li>}
          {files.map((f) => (
            <li key={f.path} className="flex gap-1.5" title={f.path}>
              <span className={`w-3 shrink-0 font-bold ${f.status === 'A' ? 'text-emerald-400' : f.status === 'D' ? 'text-red-400' : 'text-amber-400'}`}>{f.status}</span>
              <span className="truncate">{f.path}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default function CommitGraph({ rootPath, refreshKey, onAction, loading }) {
  const [commits, setCommits] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const [allBranches, setAllBranches] = useState(false)
  const [open, setOpen] = useState(true)
  const [selected, setSelected] = useState(null)
  const [error, setError] = useState(null)
  const headRef = useRef(null)
  const requestId = useRef(0)

  const load = useCallback(async () => {
    if (!rootPath || !window.electron?.git?.graph) return
    const id = ++requestId.current
    try {
      const res = await window.electron.git.graph(rootPath, limit, allBranches)
      if (id !== requestId.current) return // a newer request has replaced this one
      // Status polling reloads often: keep the old array when nothing changed to avoid re-rendering
      setCommits((prev) => (JSON.stringify(prev) === JSON.stringify(res.commits) ? prev : res.commits))
      setHasMore(res.has_more)
      setError(null)
    } catch (err) {
      if (id === requestId.current) setError(err.message)
    }
  }, [rootPath, limit, allBranches])

  useEffect(() => {
    if (open) load()
  }, [load, open, refreshKey])

  useEffect(() => {
    setCommits([])
    setSelected(null)
    setLimit(PAGE)
  }, [rootPath])

  const rows = useMemo(() => layoutGraph(commits, COLORS.length), [commits])

  const tools = [
    { title: 'Go to current commit', Icon: LocateFixed, run: () => headRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }) },
    { title: 'Fetch', Icon: Download, run: () => onAction('fetch'), busy: loading.fetch },
    { title: 'Pull', Icon: ArrowDownToLine, run: () => onAction('pull'), busy: loading.pull },
    { title: 'Push', Icon: ArrowUpFromLine, run: () => onAction('push'), busy: loading.push },
    { title: 'Refresh', Icon: RefreshCw, run: load },
  ]

  return (
    <section className="border-t border-aeres-border" aria-label="Commit graph">
      <div className="flex h-8 items-center justify-between px-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-1 text-[12px] font-bold text-aeres-text">
          <ChevronDown className={`h-3 w-3 transition-transform ${open ? '' : '-rotate-90'}`} />
          Graph
        </button>
        {open && (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              title={allBranches ? 'Showing all branches. Click to show only the current branch.' : 'Showing the current branch. Click to show all branches.'}
              onClick={() => setAllBranches(!allBranches)}
              className="px-1 text-[11px] text-aeres-muted hover:text-aeres-violet"
            >
              {allBranches ? 'All' : 'Auto'}
            </button>
            {tools.map(({ title, Icon, run, busy }) => (
              <button key={title} type="button" title={title} aria-label={title} onClick={run} disabled={busy} className="rounded p-1 text-aeres-muted hover:text-aeres-violet disabled:opacity-40">
                <Icon className={`h-3 w-3 ${busy ? 'animate-pulse' : ''}`} />
              </button>
            ))}
          </div>
        )}
      </div>

      {open && error && <p className="px-3 py-2 text-[11px] text-red-400">{error}</p>}
      {open && !error && rows.length === 0 && <p className="px-3 py-3 text-[12px] text-aeres-muted">No commits yet.</p>}

      {open && rows.map(({ commit, column, color, lines, below, width }) => {
        const isHead = commit.is_head
        const isSelected = selected === commit.id
        const svgWidth = laneX(width)
        const stroke = COLORS[color]
        return (
          <div key={commit.id} ref={isHead ? headRef : undefined}>
            <button
              type="button"
              aria-expanded={isSelected}
              onClick={() => setSelected(isSelected ? null : commit.id)}
              title={`${commit.subject}\n${commit.author}, ${new Date(commit.time * 1000).toLocaleString()}\n${commit.id.slice(0, 8)}`}
              className={`flex w-full items-center gap-1.5 pr-2 text-left hover:bg-white/5 ${isSelected ? 'bg-white/5' : ''}`}
              style={{ height: ROW }}
            >
              <svg width={svgWidth} height={ROW} className="shrink-0" aria-hidden="true">
                {lines.map((line, i) => (
                  <path key={i} d={linePath(line)} fill="none" strokeWidth="2" style={{ stroke: COLORS[line.color] }} />
                ))}
                <circle
                  cx={laneX(column)}
                  cy={ROW / 2}
                  r={isHead ? 5 : 4}
                  strokeWidth={isHead ? 2.5 : 1}
                  style={{ fill: isHead ? 'var(--aeres-surface)' : stroke, stroke: isHead ? stroke : 'var(--aeres-surface)' }}
                />
                {commit.parents.length > 1 && !isHead && <circle cx={laneX(column)} cy={ROW / 2} r="1.5" style={{ fill: 'var(--aeres-surface)' }} />}
              </svg>
              <span className={`min-w-0 flex-1 truncate text-[12px] text-aeres-text ${isHead ? 'font-bold' : ''}`}>
                {commit.subject}
                <span className="ml-1.5 text-[11px] font-normal text-aeres-muted">{commit.author}</span>
              </span>
              {badgesFor(commit.refs).map((r) => <RefBadge key={`${r.type}:${r.name}`} gitRef={r} color={stroke} />)}
            </button>
            {isSelected && (
              <div className="flex gap-1.5 bg-white/5">
                <div className="relative shrink-0" style={{ width: svgWidth }}>
                  {below.map((lane, i) => (
                    <div key={i} className="absolute inset-y-0 w-0.5" style={{ left: laneX(i) - 1, backgroundColor: COLORS[lane.color] }} />
                  ))}
                </div>
                <CommitDetails rootPath={rootPath} commit={commit} />
              </div>
            )}
          </div>
        )
      })}

      {open && hasMore && (
        <button type="button" onClick={() => setLimit(limit + PAGE)} className="w-full py-2 text-[12px] font-semibold text-aeres-muted hover:text-aeres-violet">
          Load more commits
        </button>
      )}
    </section>
  )
}
