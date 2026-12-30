import { useCallback, useEffect, useRef, useState } from 'react'
import { runCommand } from '../../commands.js'
import { useStore } from '../../store.js'
import { openTerminal } from '../../utils/terminalActions.js'
import TerminalPanel from './TerminalPanel.jsx'
import ProblemsPanel from '../Panels/ProblemsPanel.jsx'

const PROFILE_GROUPS = [
  { kind: 'windows', name: 'Windows shells' },
  { kind: 'unix', name: 'Shells' },
  { kind: 'wsl', name: 'WSL' },
  { kind: 'js-debug', name: 'Debug' },
]

const JS_DEBUG_HINT = 'Every Node program started here opens a debugger port (node --inspect). Attach with Chrome DevTools at chrome://inspect. The Aeres debugger cannot attach to Node yet.'

// A small letter badge for each kind of terminal
function profileBadge(p) {
  if (p.kind === 'js-debug') return { text: 'JS', fill: 'bg-[#ffe066]' }
  if (p.kind === 'wsl') return { text: (p.name || 'L')[0].toUpperCase(), fill: 'bg-[#ffc9a8]' }
  return {
    powershell: { text: 'PS', fill: 'bg-[#bfe0ff]' },
    pwsh: { text: '7', fill: 'bg-[#c9c2ff]' },
    cmd: { text: 'C', fill: 'bg-[#e6e6e6]' },
    'git-bash': { text: 'G', fill: 'bg-[#ffb3c1]' },
  }[p.id] || { text: (p.name || '$')[0].toUpperCase(), fill: 'bg-[#c3f0ca]' }
}

function ProfileBadge({ profile }) {
  const { text, fill } = profileBadge(profile)
  return (
    <span aria-hidden="true" className={`flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border-2 border-aeres-ink px-0.5 text-[10px] font-bold leading-none text-black ${fill}`}>
      {text}
    </span>
  )
}

/** The chevron next to +: every kind of terminal this computer has. */
function ProfileMenu() {
  const [open, setOpen] = useState(false)
  const [profiles, setProfiles] = useState(null)
  const buttonRef = useRef(null)
  const menuRef = useRef(null)

  const close = (focusButton = true) => {
    setOpen(false)
    if (focusButton) buttonRef.current?.focus()
  }

  useEffect(() => {
    const onOpen = () => setOpen(true)
    window.addEventListener('aeres:terminal-profiles-menu', onOpen)
    return () => window.removeEventListener('aeres:terminal-profiles-menu', onOpen)
  }, [])

  useEffect(() => {
    if (!open) return
    let live = true
    Promise.resolve(window.electron?.terminal?.profiles?.() || []).then((list) => { if (live) setProfiles(list) }).catch(() => live && setProfiles([]))
    return () => { live = false }
  }, [open])

  // Focus the first row once the rows are there
  useEffect(() => {
    if (open && profiles) menuRef.current?.querySelector('[role="menuitem"]')?.focus()
  }, [open, profiles])

  const onKeyDown = (e) => {
    const items = [...(menuRef.current?.querySelectorAll('[role="menuitem"]') || [])]
    const at = items.indexOf(document.activeElement)
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key]
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    } else if (e.key === 'Tab') {
      close(false)
    } else if (move !== undefined && items.length) {
      e.preventDefault()
      items[(move + items.length) % items.length].focus()
    }
  }

  const start = (profile) => {
    close(false)
    openTerminal({ profile: profile.id })
  }

  const shown = (profiles || []).filter((p) => p.available !== false)

  return (
    <div className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) } }}
        className="flex h-5 w-4 items-center justify-center rounded border border-aeres-border/30 bg-white/5 text-aeres-text transition duration-75 hover:bg-white/10"
        title="Open a terminal of another kind"
        aria-label="Open a terminal of another kind"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => close(false)} />
          <div
            ref={menuRef}
            role="menu"
            aria-label="New terminal of a kind"
            onKeyDown={onKeyDown}
            className="aeres-ink-card absolute bottom-full right-0 z-50 mb-1 max-h-80 w-64 overflow-y-auto p-1 text-[13px]"
          >
            {!profiles && <div className="px-3 py-2 text-aeres-muted">Looking for terminals...</div>}
            {profiles && shown.length === 0 && <div className="px-3 py-2 text-aeres-muted">No terminals found.</div>}
            {PROFILE_GROUPS.map((group) => {
              const items = shown.filter((p) => p.kind === group.kind)
              if (!items.length) return null
              return (
                <div key={group.kind} role="group" aria-label={group.name}>
                  <div className="px-2 pb-0.5 pt-1.5 text-[12px] font-semibold text-aeres-muted">{group.name}</div>
                  {items.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      role="menuitem"
                      onClick={() => start(p)}
                      title={p.kind === 'js-debug' ? JS_DEBUG_HINT : p.shell || p.name}
                      className="aeres-menu-item flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left font-semibold"
                    >
                      <ProfileBadge profile={p} />
                      <span className="truncate">{p.name}</span>
                    </button>
                  ))}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

export default function TerminalTabs() {
  const terminals = useStore((s) => s.terminals)
  const activeTerminalId = useStore((s) => s.activeTerminalId)
  const removeTerminal = useStore((s) => s.removeTerminal)
  const setTerminalPanelOpen = useStore((s) => s.setTerminalPanelOpen)
  const diagnostics = useStore((s) => s.diagnostics)
  const outputLog = useStore((s) => s.outputLog)

  const [activeTab, setActiveTab] = useState('terminal')

  const problemsCount = Object.values(diagnostics).reduce(
    (acc, markers) => acc + (markers || []).length,
    0
  )

  const killTerminal = useCallback(
    async (id) => {
      if (!id) return
      const e = window.electron
      if (e) {
        try { await e.terminal.kill(id) } catch { /* ok */ }
      }
      removeTerminal(id)
    },
    [removeTerminal]
  )

  // Listener for switching active tab programmatically
  useEffect(() => {
    const handleSelectTab = (e) => {
      if (e.detail) {
        setActiveTab(e.detail)
      }
    }
    window.addEventListener('aeres:select-terminal-tab', handleSelectTab)
    return () => {
      window.removeEventListener('aeres:select-terminal-tab', handleSelectTab)
    }
  }, [])

  return (
    <div className="flex h-full flex-col bg-aeres-bg">
      {/* ── Unified Bottom Header Switcher ── */}
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-aeres-border bg-aeres-surface px-2">
        <div className="flex shrink-0 items-center gap-1 h-full">
          {/* Problems Tab */}
          <button
            type="button"
            onClick={() => setActiveTab('problems')}
            className={`flex items-center gap-1.5 px-3 h-full text-xs font-semibold border-b-2 transition ${
              activeTab === 'problems'
                ? 'text-white border-aeres-violet'
                : 'text-aeres-muted border-transparent hover:text-aeres-text'
            }`}
          >
            Problems
            {problemsCount > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-aeres-violet px-1 text-[12px] font-bold text-white shadow-sm">
                {problemsCount}
              </span>
            )}
          </button>

          {/* Output Tab */}
          <button
            type="button"
            onClick={() => setActiveTab('output')}
            className={`px-3 h-full text-xs font-semibold border-b-2 transition ${
              activeTab === 'output'
                ? 'text-white border-aeres-violet'
                : 'text-aeres-muted border-transparent hover:text-aeres-text'
            }`}
          >
            Output
          </button>

          {/* Terminal Tab */}
          <button
            type="button"
            onClick={() => setActiveTab('terminal')}
            className={`px-3 h-full text-xs font-semibold border-b-2 transition ${
              activeTab === 'terminal'
                ? 'text-white border-aeres-violet'
                : 'text-aeres-muted border-transparent hover:text-aeres-text'
            }`}
          >
            Terminal
          </button>
        </div>

        {/* Right side controls matching User's requested shell switcher layout */}
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-xs text-aeres-muted pr-1">
          {activeTab === 'terminal' && (
            <div className="flex min-w-0 items-center gap-1.5">
              {/* Active terminal tabs list */}
              <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
                {terminals.map((t) => (
                  <div
                    key={t.id}
                    ref={t.id === activeTerminalId ? (el) => el?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) : undefined}
                    className={`flex shrink-0 items-center gap-1.5 px-2 py-0.5 rounded text-[12px] font-mono border transition duration-75 whitespace-nowrap ${
                      t.id === activeTerminalId
                        ? 'bg-aeres-violet/20 border-aeres-violet text-white font-bold'
                        : 'bg-white/5 border-aeres-border/20 text-slate-400 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => useStore.setState({ activeTerminalId: t.id })}
                      title={t.name}
                      className="max-w-[140px] truncate"
                    >
                      {t.name}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        killTerminal(t.id)
                      }}
                      className="text-slate-500 hover:text-red-400 font-bold ml-1 text-[12px] cursor-pointer"
                      title="Close Terminal"
                      aria-label={`Close ${t.name}`}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>

              {/* + opens the default terminal (Settings, Default terminal); the chevron lists every kind */}
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => openTerminal()}
                  className="flex h-5 w-5 items-center justify-center bg-white/5 hover:bg-white/10 rounded border border-aeres-border/30 text-aeres-text text-sm font-bold transition duration-75"
                  title="New terminal"
                  aria-label="New terminal"
                >
                  +
                </button>
                <ProfileMenu />
              </div>

              <div className="h-4 w-px bg-aeres-border/40 mx-0.5" />
            </div>
          )}

          {/* Open in Browser button */}
          <button
            type="button"
            onClick={() => runCommand('browser')}
            className="flex h-5 shrink-0 items-center gap-1 px-1.5 hover:bg-white/10 rounded border border-aeres-border/30 text-aeres-muted hover:text-emerald-400 transition duration-75 text-[12px]"
            title="Open an address in your browser" aria-label="Open an address in your browser"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
          </button>

          {/* Close panel ▾ button */}
          <button
            type="button"
            onClick={() => setTerminalPanelOpen(false)}
            className="flex h-5 w-5 items-center justify-center hover:bg-white/10 rounded border border-aeres-border/30 text-aeres-muted hover:text-red-400 transition duration-75"
            title="Hide Bottom Panel"
            aria-label="Hide Bottom Panel"
          >
            ▾
          </button>
        </div>
      </div>

      {/* ── Unified Panel Content ── */}
      <div className="relative min-h-0 flex-1">
        {/* Problems Tab Panel */}
        {activeTab === 'problems' && (
          <div className="h-full w-full overflow-hidden bg-aeres-bg">
            <ProblemsPanel />
          </div>
        )}

        {/* Output Tab Panel */}
        {activeTab === 'output' && (
          <div className="flex h-full items-start justify-start text-xs text-aeres-muted bg-aeres-bg font-mono p-3 overflow-y-auto leading-relaxed select-text">
            <div className="w-full text-left font-mono">
              {outputLog.length === 0 ? (
                <div className="text-aeres-muted/50 italic">No output to display yet.</div>
              ) : (
                outputLog.map((log) => (
                  <div key={log.id} className="whitespace-pre-wrap break-words border-b border-aeres-border/30 pb-1 mb-1">
                    <span className="text-slate-500 mr-2">[{log.time}]</span>
                    {log.type === 'info' && <span className="text-blue-400 mr-1">[info]</span>}
                    {log.type === 'success' && <span className="text-emerald-400 mr-1">[success]</span>}
                    {log.type === 'warning' && <span className="text-amber-400 mr-1">[warning]</span>}
                    {log.type === 'error' && <span className="text-red-400 mr-1">[error]</span>}
                    <span className={log.type === 'error' ? 'text-red-300' : 'text-slate-300'}>{log.msg}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Terminal Tab Panel — always mounted, visibility controlled by CSS */}
        <div className="h-full w-full" style={{ display: activeTab === 'terminal' ? 'block' : 'none' }}>
          {terminals.length === 0 ? (
            <div className="flex h-full items-center justify-center bg-aeres-bg">
              <button
                type="button"
                onClick={() => openTerminal()}
                className="rounded border border-aeres-border px-4 py-1.5 text-xs text-aeres-muted transition hover:border-aeres-violet hover:text-aeres-text"
              >
                New Terminal
              </button>
            </div>
          ) : (
            terminals.map((term) => (
              <TerminalPanel
                key={term.id}
                terminalId={term.id}
                isActive={term.id === activeTerminalId}
              />
            ))
          )}
        </div>
      </div>
    </div>
  )
}
