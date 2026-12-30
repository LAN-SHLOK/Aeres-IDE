import { useState, useRef, useEffect } from 'react'
import { COMMANDS, runCommand } from '../../commands.js'
import { useStore } from '../../store.js'

// Names from commands.js; '-' is a line; [title, names] is a submenu
const MENUS = [
  ['File', ['newFile', 'openFile', 'openFolder', 'newProject', 'newWindow', '-', 'save', 'saveAs', '-', 'saveSession', 'sessions', '-',
    'closeTab', 'closeAllTabs', 'reopenTab', '-',
    ['Preferences', ['settings', 'colorTheme', 'fileIconTheme', 'productIconTheme', 'shortcuts', 'snippets']], '-', 'exit']],
  ['Edit', ['undo', 'redo', '-', 'cut', 'copy', 'paste', '-', 'find', 'replace', '-', 'comment', 'format', 'rename', 'fold']],
  ['Selection', ['selectAll', 'nextMatch', 'cursorBelow']],
  ['View', ['palette', '-', ['Appearance', ['fullScreen', 'zen', 'typewriter', '-', 'zoomIn', 'zoomOut', 'zoomReset']], '-',
    'explorer', 'search', 'sourceControl', 'runAndDebug', 'extensions', 'testing', 'radar', '-', 'browser', '-',
    'problems', 'output', 'toggleTerminal', '-', 'wordWrap']],
  ['Go', ['cursorBack', 'cursorForward', '-', 'nextEditor', 'previousEditor', '-', 'goToFile', 'goToSymbol', '-',
    'definition', 'implementation', 'references', '-', 'goToLine', 'bracket', '-', 'nextProblem', 'previousProblem']],
  ['Run', ['runFile', 'liveServer', '-', 'debugStart', 'debugStop', 'stepOver', 'stepInto', 'stepOut']],
  ['Terminal', ['newTerminal', 'toggleTerminal', '-', 'runFile', 'runSelection']],
  ['Aeres AI', ['chat', 'agent', '-', 'modernize', 'health', 'testing', 'problems']],
  ['Help', ['palette', 'docs', 'shortcuts', 'playground', '-', 'releases', 'reportIssue', '-', 'license', 'privacy', '-', 'updates', 'about']],
]

function MenuItems({ items, close, className }) {
  const [openSub, setOpenSub] = useState(null)
  const itemClass = 'w-full flex items-center justify-between px-4 py-1.5 text-[12px] text-slate-300 hover:bg-violet-600/30 hover:text-white focus:bg-violet-600/30 focus:text-white focus:outline-none transition-colors group'
  return (
    <div role="menu" className={`absolute bg-slate-900/95 backdrop-blur-lg border border-slate-700/50 py-1 shadow-2xl rounded-sm ${className}`}>
      {items.map((item, i) => {
        if (item === '-') return <div key={i} role="separator" className="my-1 border-b border-slate-800/50" />
        if (Array.isArray(item)) {
          return (
            <div key={item[0]} className="relative" onMouseEnter={() => setOpenSub(i)} onMouseLeave={() => setOpenSub(null)}>
              <button role="menuitem" aria-haspopup="menu" aria-expanded={openSub === i} className={itemClass} onClick={() => setOpenSub(i)}>
                <span>{item[0]}</span>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="ml-1 opacity-60"><path d="m9 18 6-6-6-6"/></svg>
              </button>
              {openSub === i && <MenuItems items={item[1]} close={close} className="left-full top-0 z-[1001] w-60" />}
            </div>
          )
        }
        const command = COMMANDS[item]
        return (
          <button key={i} role="menuitem" className={itemClass} onClick={() => { close(); runCommand(item) }}>
            <span>{command.label}</span>
            <span className="text-[12px] text-slate-400 group-hover:text-white/80 ml-4 whitespace-nowrap">{command.keys}</span>
          </button>
        )
      })}
    </div>
  )
}

export default function MainMenuBar() {
  const [activeMenu, setActiveMenu] = useState(null)
  const menuRef = useRef(null)
  const rootPath = useStore((s) => s.rootPath)
  const close = () => setActiveMenu(null)

  useEffect(() => {
    if (!activeMenu) return
    const onMouseDown = (e) => { if (!menuRef.current?.contains(e.target)) close() }
    // Arrow keys move through the open menu, Escape closes it
    const onKeyDown = (e) => {
      const items = [...menuRef.current.querySelectorAll('[role=menu] [role=menuitem]')]
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
      if (e.key === 'Escape') close()
      else if (step) items.at((items.indexOf(document.activeElement) + step + (step < 0 && !items.includes(document.activeElement) ? 1 : 0)) % items.length)?.focus()
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const names = MENUS.map(([name]) => name)
        setActiveMenu(names.at((names.indexOf(activeMenu) + (e.key === 'ArrowRight' ? 1 : -1)) % names.length))
      } else return
      e.preventDefault()
      e.stopPropagation()
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [activeMenu])

  return (
    <div className="flex items-center h-8 bg-slate-900/50 backdrop-blur-xl border-b border-slate-800/50 select-none z-40" ref={menuRef}>
      <div role="menubar" className="flex items-center h-full ml-2">
        {MENUS.map(([name, items]) => (
          <div key={name} className="relative h-full">
            <button
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={activeMenu === name}
              className={`px-3 h-full text-[12px] text-slate-300 hover:bg-white/5 transition-colors ${activeMenu === name ? 'bg-white/5' : ''}`}
              onMouseEnter={() => activeMenu && setActiveMenu(name)}
              onClick={() => setActiveMenu(activeMenu === name ? null : name)}
            >
              {name}
            </button>
            {activeMenu === name && <MenuItems items={items} close={close} className="left-0 top-full z-[1000] w-72" />}
          </div>
        ))}
      </div>

      <div className="flex-1 flex items-center justify-center pointer-events-none">
         <span className="text-[12px] text-slate-500 font-medium opacity-60 italic">
            {rootPath ? rootPath.split(/[/\\]/).pop() : 'Aeres IDE'}
         </span>
      </div>

    </div>
  )
}
