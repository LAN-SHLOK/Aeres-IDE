import { useEffect, useState } from 'react'
import { COMMANDS } from '../../commands.js'

export default function KeybindingModal({ onClose }) {
  useEffect(() => {
    const handler = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  const [query, setQuery] = useState('')
  const shortcuts = Object.entries(COMMANDS).filter(([, c]) => c.keys && `${c.label} ${c.keys}`.toLowerCase().includes(query.toLowerCase()))

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div 
        className="w-[680px] max-w-[95vw] bg-aeres-surface border border-aeres-border rounded-xl shadow-2xl overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 bg-aeres-raised">
          <h2 className="text-sm font-semibold text-white tracking-wide">Keyboard Shortcuts</h2>
          <button onClick={onClose} aria-label="Close" className="text-aeres-muted flex items-center justify-center hover:text-white transition">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </button>
        </div>
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search a command or a shortcut"
          aria-label="Search shortcuts"
          className="mx-4 mt-4 px-3 py-1.5 bg-black/30 border border-white/10 rounded text-xs text-white focus:outline-none focus:border-aeres-violet"
        />
        <div className="p-4 grid grid-cols-2 gap-x-6 gap-y-3 max-h-[60vh] overflow-y-auto">
          {shortcuts.map(([id, c]) => (
            <div key={id} className="flex justify-between items-center text-xs">
              <span className="text-aeres-muted">{c.label}</span>
              <span className="bg-aeres-raised text-aeres-accent px-2 py-0.5 rounded font-mono border border-[#3d3d3d] shadow-sm">{c.keys}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
