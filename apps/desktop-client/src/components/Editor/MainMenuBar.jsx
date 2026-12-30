import { useState, useRef, useEffect } from 'react'
import { COMMANDS, runCommand } from '../../commands.js'

// Names from commands.js; '-' is a line; [title, names] is a submenu
// Six menus, grouped by what a student wants to do (not a copy of another editor's menu list)
const MENUS = [
  ['File', ['newFile', 'openFile', 'openFolder', 'newProject', 'newWindow', '-', 'save', 'saveAs', '-', 'saveSession', 'sessions', '-',
    'closeTab', 'closeAllTabs', 'reopenTab', '-',
    ['Preferences', ['settings', 'colorTheme', 'fileIconTheme', 'productIconTheme', 'shortcuts', 'snippets']], '-', 'exit']],
  ['Edit', ['undo', 'redo', '-', 'cut', 'copy', 'paste', '-', 'find', 'replace', '-', 'comment', 'format', 'rename', 'fold', '-',
    ['Selection', ['selectAll', 'nextMatch', 'cursorBelow']]]],
  ['View', ['palette', '-', ['Appearance', ['fullScreen', 'zen', 'present', 'typewriter', '-', 'zoomIn', 'zoomOut', 'zoomReset']],
    ['Go to', ['goToFile', 'goToSymbol', 'goToLine', '-', 'definition', 'implementation', 'references', '-', 'cursorBack', 'cursorForward',
      'nextEditor', 'previousEditor', 'bracket', '-', 'nextProblem', 'previousProblem']], '-',
    'explorer', 'search', 'sourceControl', 'runAndDebug', 'extensions', 'testing', 'radar', '-', 'browser', '-',
    'problems', 'output', 'toggleTerminal', '-', 'wordWrap']],
  ['Run', ['runFile', 'runSelection', 'liveServer', '-', 'debugStart', 'debugStop', 'stepOver', 'stepInto', 'stepOut', '-', 'newTerminal', 'toggleTerminal']],
  ['Aeres', ['chat', 'agent', '-', 'modernize', 'health', 'testing', 'problems']],
  ['Help', ['palette', 'docs', 'shortcuts', 'playground', '-', 'releases', 'reportIssue', '-', 'license', 'privacy', '-', 'updates', 'about']],
]

function MenuItems({ items, close, className }) {
  const [openSub, setOpenSub] = useState(null)
  const itemClass = 'aeres-menu-item w-full flex items-center justify-between px-3 py-1.5 text-[13px] rounded-lg focus:outline-none group'
  return (
    <div role="menu" className={`aeres-ink-card absolute p-1 ${className}`}>
      {items.map((item, i) => {
        if (item === '-') return <div key={i} role="separator" className="my-1 mx-2 border-b-2 border-dashed border-aeres-border" />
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
            <span className="aeres-menu-keys ml-4 whitespace-nowrap text-[12px]">{command.keys}</span>
          </button>
        )
      })}
    </div>
  )
}

/** The menus. Shown inside the title bar, so the window has one bar less. */
export default function MainMenuBar() {
  const [activeMenu, setActiveMenu] = useState(null)
  const menuRef = useRef(null)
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
    <div className="flex items-center h-full select-none" ref={menuRef}>
      <div role="menubar" aria-label="Menus" className="flex items-center h-full gap-0.5">
        {MENUS.map(([name, items]) => (
          <div key={name} className="relative h-full flex items-center">
            <button
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={activeMenu === name}
              className={`aeres-menu-top h-7 px-2.5 rounded-lg text-[13px] font-semibold ${activeMenu === name ? 'is-open' : ''}`}
              onMouseEnter={() => activeMenu && setActiveMenu(name)}
              onClick={() => setActiveMenu(activeMenu === name ? null : name)}
            >
              {name}
            </button>
            {activeMenu === name && <MenuItems items={items} close={close} className="left-0 top-full mt-1 z-[1000] w-72" />}
          </div>
        ))}
      </div>
    </div>
  )
}
