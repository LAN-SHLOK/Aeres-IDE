import { useEffect, useState } from 'react'
import { Package, GitBranch } from 'lucide-react'
import { useStore } from '../store.js'
import { runCommand } from '../commands.js'

export default function StatusBar() {
  const gitStatus = useStore((s) => s.gitStatus)
  const diagnostics = useStore((s) => s.diagnostics)
  const activeTabId = useStore((s) => s.activeTabId)
  const tabs = useStore((s) => s.tabs)
  const gitTask = useStore((s) => s.gitTask)
  const backendUrl = useStore((s) => s.backendUrl)
  const cursorLine = useStore((s) => s.cursorLine || 1)
  const cursorColumn = useStore((s) => s.cursorColumn || 1)
  const selectedCount = useStore((s) => s.selectedCount || 0)
  const selectedLinesCount = useStore((s) => s.selectedLinesCount || 0)
  
  const activeTab = tabs.find(t => t.id === activeTabId)
  const [backendStatus, setBackendStatus] = useState('Offline')
  const lspStatus = useStore((s) => s.lspStatus)
  
  const rootPath = useStore((s) => s.rootPath)
  const activeEnvironment = useStore((s) => s.activeEnvironment)
  const setEnvSelectorOpen = useStore((s) => s.setEnvSelectorOpen)
  const refreshEnvironments = useStore((s) => s.refreshEnvironments)

  useEffect(() => {
    if (rootPath) {
      refreshEnvironments()
    }
  }, [rootPath, refreshEnvironments])

  useEffect(() => {
    if (!backendUrl) {
      setBackendStatus('Offline')
      return
    }

    let isMounted = true
    const checkHealth = async () => {
      try {
        const resp = await fetch(`${backendUrl}/api/health`)
        if (resp.ok && isMounted) {
          setBackendStatus('Connected')
        } else if (isMounted) {
          setBackendStatus('Offline')
        }
      } catch {
        if (isMounted) setBackendStatus('Offline')
      }
    }

    checkHealth()
    const int = setInterval(checkHealth, 5000)

    return () => {
      isMounted = false
      clearInterval(int)
    }
  }, [backendUrl])

  // Count errors and warnings
  const allDiags = Object.values(diagnostics).flat()
  const errorCount = allDiags.filter((d) => (d?.severity || '').toLowerCase() === 'error').length
  const warningCount = allDiags.filter((d) => (d?.severity || '').toLowerCase() === 'warning').length

  const lsp = activeTab && lspStatus[activeTab.language]
  // Counts are little stickers: the word says it, the colour only helps
  const count = (n, one, many, fill) => (
    <button
      type="button"
      onClick={() => runCommand('problems')}
      title="Open the list of problems"
      className={`flex h-5 items-center gap-1 rounded-md border-2 border-aeres-ink px-1.5 text-[12px] font-semibold text-black ${n ? fill : 'bg-white/70'}`}
    >
      {n} {n === 1 ? one : many}
    </button>
  )

  return (
    <footer className="aeres-statusbar select-none">
      <div className="flex h-full min-w-0 items-center gap-3">
        <span className="flex items-center gap-1.5" title="Git branch">
          <GitBranch size={13} className="shrink-0" aria-hidden="true" />
          {gitStatus.branch || 'No Git'}
        </span>
        {gitTask && (
          <span className="flex items-center gap-1.5" role="status">
            <span className="h-3 w-3 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {gitTask}
          </span>
        )}
        {count(errorCount, 'error', 'errors', 'bg-red-300')}
        {count(warningCount, 'warning', 'warnings', 'bg-yellow-300')}
      </div>

      <div className="flex h-full min-w-0 items-center gap-3">
        {activeTab && (
          <>
            <span>
              Ln {cursorLine}, Col {cursorColumn}
              {selectedCount > 0 && ` (${selectedLinesCount > 0 ? `${selectedLinesCount} lines, ` : ''}${selectedCount} selected)`}
            </span>
            <span className="capitalize">{activeTab.language || 'plain text'}</span>
          </>
        )}
        <button
          type="button"
          onClick={() => setEnvSelectorOpen(true)}
          title="Choose the Python environment"
          className="flex items-center gap-1.5"
        >
          <Package size={13} className="shrink-0" aria-hidden="true" />
          {activeEnvironment?.name || 'No environment'}
        </button>
        {lsp && (
          <span title="Language server: completions and errors as you type">
            Language help: {lsp === 'ready' ? 'on' : lsp}
          </span>
        )}
        <span role="status" className="flex items-center gap-1.5">
          {backendStatus === 'Connected'
            ? <><span className="h-2.5 w-2.5 rounded-full border-2 border-current bg-emerald-400" aria-hidden="true" />AI ready</>
            : <><span className="h-2.5 w-2.5 rotate-45 border-2 border-current bg-red-400" aria-hidden="true" />AI offline</>}
        </span>
      </div>
    </footer>
  )
}
