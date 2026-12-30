import { Avatar } from '../utils/avatars.jsx'
import { useStore } from '../store.js'
import { runCommand } from '../commands.js'

/** minimal: only moving and the window buttons, for the screens before the IDE opens (UI-26).
 *  menus: the menu bar, shown next to the name so the window has one bar, not two */
export default function TitleBar({ minimal = false, menus = null }) {
  const theme = useStore((s) => s.theme)
  const authStatus = useStore((s) => s.authStatus)
  const isCutie = theme?.startsWith('cutie')

  const handleMinimize = () => {
    if (window.electron?.window?.minimize) {
      window.electron.window.minimize()
    } else {
      console.warn('Minimize not supported in this environment')
    }
  }

  const handleMaximize = () => {
    if (window.electron?.window?.maximize) {
      window.electron.window.maximize()
    } else {
      console.warn('Maximize not supported in this environment')
    }
  }

  const handleClose = () => {
    if (window.electron?.window?.close) {
      window.electron.window.close()
    } else {
      window.close()
    }
  }

  const handleNewWindow = () => {
    window.electron?.window?.newWindow()
  }

  const quiet = 'text-aeres-muted hover:bg-aeres-raised hover:text-aeres-text'

  return (
    <div className="h-11 w-full flex items-center gap-3 select-none z-[100] bg-aeres-bg" data-tauri-drag-region>
      {/* Left: the name, then the menus. Windows keeps its window buttons on the right. */}
      <div data-tauri-drag-region className={`flex shrink-0 items-center gap-2 ${window.electron?.isMac ? 'pl-20' : 'pl-3'}`}>
        <img src="/logo.png" alt="" width="20" height="20" className="pointer-events-none" />
        <span data-tauri-drag-region className={`font-display text-[15px] font-bold text-aeres-text ${isCutie ? '' : 'font-semibold'}`}>Aeres</span>
      </div>
      {!minimal && menus}

      {/* Middle: go to a file */}
      <div data-tauri-drag-region className="flex min-w-0 flex-1 justify-center px-2">
        {!minimal && (
        <button
          type="button"
          className="aeres-sticker h-8 w-full max-w-[400px] justify-start rounded-full px-3 text-aeres-muted"
          onClick={() => useStore.getState().setQuickOpenOpen(true)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <span className="text-[13px] truncate">Go to a file</span>
          <span className="ml-auto flex items-center gap-1 text-aeres-text">
            <kbd className="rounded-md border-2 border-aeres-ink bg-aeres-pink/40 px-1.5 text-[12px] font-sans font-semibold">Ctrl</kbd>
            <kbd className="rounded-md border-2 border-aeres-ink bg-aeres-pink/40 px-1.5 text-[12px] font-sans font-semibold">P</kbd>
          </span>
        </button>
        )}
      </div>

      {/* Right: account, new window, window buttons */}
      <div className="flex shrink-0 items-center h-full pr-1 gap-1">
        {!minimal && authStatus?.authenticated && (
          <div className="flex items-center gap-1.5" title={authStatus.email}>
            <button
              type="button"
              onClick={() => runCommand('profile')}
              title="Profile and AI usage"
              aria-label="Profile and AI usage"
              className="flex h-7 w-7 items-center justify-center rounded-full transition-transform hover:-translate-y-px"
            >
              <Avatar email={authStatus.email} size={28} />
            </button>
            <span className="hidden max-w-[140px] truncate text-[12px] text-aeres-text 2xl:inline">{authStatus.email}</span>
            <button
              type="button"
              onClick={async () => {
                if (window.electron?.auth?.logout) {
                  await window.electron.auth.logout();
                  useStore.getState().setAuthStatus({ authenticated: false, email: null });
                }
              }}
              title="Sign out"
              aria-label="Sign out"
              className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${quiet}`}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
            </button>
          </div>
        )}

        {!minimal && <button
          type="button"
          onClick={handleNewWindow}
          title="New window (Ctrl+Shift+N)"
          aria-label="New window"
          className={`w-9 h-8 flex items-center justify-center rounded-lg transition-colors ${quiet}`}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="13" height="13" rx="1"/>
            <path d="M8 21h13a1 1 0 0 0 1-1V8"/>
          </svg>
        </button>}

        {!window.electron?.isMac && (
          <>
            <button type="button" aria-label="Minimize" title="Minimize" onClick={handleMinimize}
              className={`w-11 h-8 flex items-center justify-center rounded-lg transition-colors ${quiet}`}>
              <svg width="12" height="2" viewBox="0 0 12 2" fill="currentColor" aria-hidden="true"><rect width="12" height="1.5"/></svg>
            </button>
            <button type="button" aria-label="Maximize or restore" title="Maximize or restore" onClick={handleMaximize}
              className={`w-11 h-8 flex items-center justify-center rounded-lg transition-colors ${quiet}`}>
              <svg width="11" height="11" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><rect x="0.7" y="0.7" width="8.6" height="8.6" rx="1.5"/></svg>
            </button>
            <button type="button" aria-label="Close window" title="Close window" onClick={handleClose}
              className="w-11 h-8 flex items-center justify-center rounded-lg transition-colors text-aeres-muted hover:bg-[#e5484d] hover:text-white">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M1 1l10 10M11 1L1 11"/></svg>
            </button>
          </>
        )}
      </div>
    </div>
  )
}
