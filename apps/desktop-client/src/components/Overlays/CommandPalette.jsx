import { useCallback, useEffect, useRef, useState } from 'react'
import { COMMANDS, runCommand } from '../../commands.js'
import { openTerminal } from '../../utils/terminalActions.js'

const LIST = [
  ...Object.entries(COMMANDS).filter(([, c]) => !c.hidden).map(([id, c]) => ({ id, label: c.label, key: c.keys })),
  { id: 'runTerminalCmd', label: 'Run Terminal Command...' },
]

export default function CommandPalette({ onClose }) {
  const [mode, setMode] = useState('commands') // 'commands' | 'runCommand'
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const inputRef = useRef(null)

  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const filtered = mode === 'commands' ? LIST.filter((c) => words.every((w) => c.label.toLowerCase().includes(w))) : []

  useEffect(() => {
    const focusTimer = setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 50)
    return () => clearTimeout(focusTimer)
  }, [])

  useEffect(() => {
    setSelected(0)
  }, [query, mode])

  const executeCommand = useCallback((cmd) => {
    if (cmd.id === 'runTerminalCmd') {
      setMode('runCommand')
      setQuery('')
      return
    }
    onClose()
    runCommand(cmd.id)
  }, [onClose])

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (mode !== 'commands') {
        setMode('commands')
        setQuery('')
      } else {
        onClose()
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelected((s) => Math.min(s + 1, filtered.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelected((s) => Math.max(s - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (mode === 'runCommand') {
        const command = query.trim()
        if (command) openTerminal({ command, reuse: true })
        onClose()
      } else {
        if (filtered[selected]) executeCommand(filtered[selected])
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-[9000] flex items-start justify-center bg-black/40 pt-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[600px] overflow-hidden rounded-md border border-aeres-border bg-aeres-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center border-b border-aeres-border bg-aeres-bg px-3">
          <span className="text-aeres-muted mr-2 font-mono text-[12px] font-bold">
            {'>'}
          </span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={mode === 'runCommand' ? 'Type command and press Enter...' : 'Type a command…'}
            className="w-full bg-transparent py-2.5 text-[12px] text-aeres-text placeholder:text-aeres-muted focus:outline-none"
          />
        </div>
        <div className="max-h-[400px] overflow-y-auto py-1">
          {filtered.map((cmd, i) => (
            <div
              key={cmd.id}
              ref={i === selected ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              onClick={() => executeCommand(cmd)}
              className={`flex cursor-pointer items-center justify-between px-4 py-1.5 text-[12px] font-medium transition-colors ${
                i === selected ? 'bg-aeres-violet text-black font-semibold' : 'text-slate-300 hover:bg-white/5'
              }`}
            >
              <span>{cmd.label}</span>
              {cmd.key && mode === 'commands' && (
                <span className={`ml-4 rounded px-1.5 py-0.5 text-[12px] ${i === selected ? 'bg-black/20 text-black' : 'bg-aeres-bg text-aeres-muted'}`}>
                  {cmd.key}
                </span>
              )}
            </div>
          ))}
          {filtered.length === 0 && mode !== 'runCommand' && (
            <div className="px-4 py-3 text-sm text-aeres-muted italic">No results found</div>
          )}
          {mode === 'runCommand' && (
            <div className="px-4 py-3 text-xs text-aeres-muted italic">
              Press Enter to run in active terminal
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
