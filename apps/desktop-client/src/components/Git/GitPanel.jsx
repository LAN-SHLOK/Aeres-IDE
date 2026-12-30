import { useCallback, useEffect, useState } from 'react'
import { Undo2 } from 'lucide-react'
import { useStore } from '../../store.js'
import CommitInput from './CommitInput.jsx'
import CommitGraph from './CommitGraph.jsx'
import MergeConflict from './MergeConflict.jsx'
import { askUser } from '../../utils/ask.js'
import { detectLanguage } from '../../utils/langDetect.js'
import { baseName } from '../../utils/paths.js'
import { deletePath } from '../../utils/fileActions.js'
import { confirmUpload, suggestGitignore } from '../../utils/gitCommit.js'
import { runRemote } from '../../utils/gitRemote.js'
import { createPromptRegistry } from '../../utils/promptRegistry.js'

const DONE = { push: 'Pushed to the remote repository', pull: 'Pulled the newest changes', fetch: 'Fetched. Pull to get the new commits into your files.' }

export default function GitPanel() {
  const rootPath = useStore((s) => s.rootPath)
  const gitStatus = useStore((s) => s.gitStatus)
  const setGitStatus = useStore((s) => s.setGitStatus)

  const [diffContent, setDiffContent] = useState('')
  const [diffFile, setDiffFile] = useState(null)
  const [loading, setLoading] = useState({})
  const [error, setError] = useState(null)
  
  const [isGitRepo, setIsGitRepo] = useState(true)
  const [initing, setIniting] = useState(false)
  const showToast = useStore((s) => s.showToast)

  const [branchesInfo, setBranchesInfo] = useState({ current: '', local: [] })
  const [showBranchDropdown, setShowBranchDropdown] = useState(false)
  const [newBranchName, setNewBranchName] = useState('')
  const [creatingBranch, setCreatingBranch] = useState(false)
  const [authPrompt, setAuthPrompt] = useState(null)
  // Questions still open when the panel closes are cancelled, so their action can finish (GIT-13)
  const [prompts] = useState(createPromptRegistry)
  useEffect(() => () => prompts.cancelAll(), [prompts])
  
  const [gitAuth, setGitAuthInternal] = useState(() => {
    try {
      const saved = window.electron?.secrets?.get('git')
      return saved ? JSON.parse(saved) : null
    } catch (e) {
      return null
    }
  })

  const setGitAuth = useCallback((newAuth) => {
    setGitAuthInternal(newAuth)
    window.electron?.secrets?.set('git', newAuth ? JSON.stringify(newAuth) : '')
  }, [])
  const [remotePrompt, setRemotePrompt] = useState(null)
  const [identityPrompt, setIdentityPrompt] = useState(null)

  const fetchBranches = useCallback(async () => {
    if (!rootPath || !window.electron) return
    try {
      const info = await window.electron.git.branches(rootPath)
      setBranchesInfo(info)
    } catch (err) {
      if (err.message && (err.message.includes('not a git repository') || err.message.includes('is not recognized') || err.message.includes('command not found'))) {
         setIsGitRepo(false)
      } else {
         console.error('[GitPanel] Error fetching branches:', err)
      }
    }
  }, [rootPath])

  useEffect(() => {
    fetchBranches()
  }, [rootPath, gitStatus.branch, fetchBranches])

  // Poll git status
  useEffect(() => {
    if (!rootPath) return
    const poll = async () => {
      const e = window.electron
      if (!e) return
      try {
        const status = await e.git.status(rootPath)
        setGitStatus(status)
        setIsGitRepo(true)
      } catch (err) {
        if (err.message && (err.message.includes('not a git repository') || err.message.includes('is not recognized') || err.message.includes('command not found'))) {
          setIsGitRepo(false)
        }
      }
    }
    poll()
    const interval = setInterval(poll, 5000)
    return () => clearInterval(interval)
  }, [rootPath, setGitStatus])

  const [suggesting, setSuggesting] = useState(false)
  const handleSuggestGitignore = async () => {
    if (suggesting) return
    setSuggesting(true)
    try {
      await suggestGitignore(rootPath, { showToast })
    } catch (err) {
      setError(`Could not check .gitignore: ${err?.message || err}`)
    } finally {
      setSuggesting(false)
    }
  }

  const handleInitAndPush = async (e) => {
    e.preventDefault();
    // The "Just initialize locally" button is not a form, and must not use the address in the box
    const remoteUrl = e.currentTarget instanceof HTMLFormElement ? new FormData(e.currentTarget).get('remoteUrl') : null;
    
    if (!window.electron || !rootPath) return
    setIniting(true)
    setError(null)
    const store = useStore.getState()

    try {
      if (remoteUrl) {
        store.setGitTask('Initializing...')
      }
      const initRes = await window.electron.git.init(rootPath)
      if (!initRes?.success) throw new Error(initRes?.error || 'Failed to initialize repository')
      
      setIsGitRepo(true)
      
      if (!remoteUrl) {
        // Just local init
        const status = await window.electron.git.status(rootPath)
        setGitStatus(status)
        return
      }

      // 2. Stage All
      if (!(await confirmUpload(rootPath))) {
        const status = await window.electron.git.status(rootPath)
        setGitStatus(status)
        setError('Stopped. The repository exists only on this computer and nothing was uploaded.')
        return
      }
      store.setGitTask('Staging files...')
      const stageRes = await window.electron.git.stage(rootPath, [])
      if (!stageRes?.success) throw new Error(stageRes?.error || 'Could not stage the files')

      // 3. Commit
      store.setGitTask('Creating initial commit...')
      let commitRes = await window.electron.git.commit(rootPath, "Initial commit")
      if (!commitRes?.success) {
        const errorMsg = commitRes?.error || ''
        if (errorMsg.includes('Author identity unknown') || errorMsg.includes('tell me who you are')) {
          const identity = await prompts.ask((resolve) => setIdentityPrompt({ resolve }))
          if (identity) {
            store.setGitTask('Configuring Git Identity...')
            await window.electron.git.setConfig(rootPath, identity.name, identity.email)
            commitRes = await window.electron.git.commit(rootPath, "Initial commit")
            if (!commitRes?.success) throw new Error(commitRes?.error || 'Commit failed after config')
          } else {
            throw new Error("Identity configuration cancelled. Repository was initialized locally.")
          }
        } else {
          // If nothing was staged or other error, ignore and move on
          if (errorMsg.includes('nothing to commit') || errorMsg.includes('nothing added to commit')) {
            throw new Error("Cannot push an empty repository. Please add files (or check if folders are nested git repos) before publishing.")
          }
          throw new Error(errorMsg || 'The first commit failed')
        }
      }

      // 4. Add Remote
      store.setGitTask('Adding remote...')
      const remoteRes = await window.electron.git.addRemote(rootPath, remoteUrl)
      if (!remoteRes?.success) throw new Error(remoteRes?.error || 'Failed to add remote')

      // 5. Push
      store.setGitTask('Pushing to remote...')
      let pushRes = await window.electron.git.push(rootPath, false, gitAuth)
      if (!pushRes?.success) {
        const errorMsg = pushRes?.error || ''
        if (
          errorMsg.includes('Authentication failed') ||
          errorMsg.includes('could not read Username') ||
          errorMsg.includes('terminal prompts disabled') ||
          errorMsg.includes('Authorization') ||
          errorMsg.includes('Not Found') ||
          errorMsg.includes('credentials') ||
          errorMsg.includes('403') ||
          errorMsg.includes('Permission') ||
          errorMsg.includes('denied')
        ) {
          const newAuth = await prompts.ask((resolve) => setAuthPrompt({ action: 'push', resolve }))
          if (newAuth) {
            setGitAuth(newAuth)
            pushRes = await window.electron.git.push(rootPath, false, newAuth)
            if (!pushRes?.success) throw new Error(pushRes?.error || 'Push failed after authentication')
          } else {
            throw new Error("Authentication cancelled. Repository initialized and committed locally.")
          }
        } else {
          throw new Error(errorMsg)
        }
      }

      showToast('The project is published')
      const status = await window.electron.git.status(rootPath)
      setGitStatus(status)
      fetchBranches()
    } catch (err) {
      setError(err.message)
      // Check if we managed to init at least
      const status = await window.electron.git.status(rootPath).catch(() => null)
      if (status) {
        setIsGitRepo(true)
        setGitStatus(status)
      } else {
        setIsGitRepo(false)
      }
    } finally {
      setIniting(false)
      store.setGitTask(null)
    }
  }


  const files = gitStatus.files || []
  const conflicts = files.filter((f) => /U|AA|DD/.test(f.x + f.y))
  const merged = files.filter((f) => !conflicts.includes(f))
  const staged = merged.filter((f) => f.x !== ' ' && f.x !== '?')
  const changes = merged.filter((f) => f.y !== ' ' && f.y !== '?')
  const untracked = merged.filter((f) => f.x === '?')
  // Git counts paths from the top of the repository, which can be above the open folder
  const fullPath = (path) => `${gitStatus.root || rootPath}/${path.replace(/\/$/, '')}`

  /** Runs a Git action that answers { success, error }, then shows the new status. */
  const runGit = async (action) => {
    try {
      const res = await action()
      setError(res?.success === false ? res.error : null)
    } catch (err) {
      setError(err?.message || String(err))
    }
    setGitStatus(await window.electron.git.status(rootPath))
  }

  const handleDiscard = async (f) => {
    const isNew = f.x === '?'
    const question = isNew
      ? `Move the new file "${f.path}" to the Recycle Bin?`
      : `Discard your changes in "${f.path}"? They cannot be restored.`
    if (!(await askUser(question, { ok: 'Discard' }))) return
    await runGit(() => (isNew ? deletePath(fullPath(f.path)) : window.electron.git.discardFile(rootPath, f.path)))
  }

  const openConflict = async (path) => {
    try {
      const content = await window.electron.fs.readFile(fullPath(path))
      useStore.getState().openTab({ name: baseName(path), path: fullPath(path), content, language: detectLanguage(baseName(path)) })
    } catch (err) {
      setError(err?.message || String(err))
    }
  }

  const handleResolve = async (path, side) => {
    const which = side === 'ours' ? 'current' : 'incoming'
    if (side !== 'done' && !(await askUser(`Keep the ${which} version of "${path}"? The other version of this file is dropped.`, { ok: 'Keep' }))) return
    await runGit(() => window.electron.git.resolve(rootPath, path, side))
  }

  const handleAbortMerge = async () => {
    if (await askUser('Cancel the merge? Your files go back to how they were before it.', { ok: 'Cancel merge', cancel: 'Keep merging' })) {
      await runGit(() => window.electron.git.mergeAbort(rootPath))
    }
  }

  const handleStage = useCallback(async (filePaths) => {
    const e = window.electron
    if (!e || !rootPath) return
    const res = await e.git.stage(rootPath, Array.isArray(filePaths) ? filePaths : [filePaths])
    setError(res?.success ? null : res?.error || 'Could not stage the file')
    const status = await e.git.status(rootPath)
    setGitStatus(status)
  }, [rootPath, setGitStatus])

  const handleUnstage = useCallback(async (filePaths) => {
    const e = window.electron
    if (!e || !rootPath) return
    const res = await e.git.unstage(rootPath, Array.isArray(filePaths) ? filePaths : [filePaths])
    setError(res?.success ? null : res?.error || 'Could not unstage the file')
    const status = await e.git.status(rootPath)
    setGitStatus(status)
  }, [rootPath, setGitStatus])

  const handleDiff = useCallback(async (filePath, isStagedDiff) => {
    const e = window.electron
    if (!e || !rootPath) return
    if (diffFile === filePath) { setDiffFile(null); setDiffContent(''); return }
    const diff = await e.git.diff(rootPath, filePath, isStagedDiff)
    setDiffContent(diff || 'No changes')
    setDiffFile(filePath)
  }, [rootPath, diffFile])

  const handleCommit = useCallback(async (msg, amend) => {
    if (!msg?.trim() && !amend) return
    if (conflicts.length) { setError('Resolve the merge conflicts first.'); return }
    if (staged.length === 0 && !amend && !gitStatus.merging) { setError('Stage at least one file first.'); return }
    const e = window.electron
    if (!e || !rootPath) return
    setLoading((l) => ({ ...l, commit: true }))
    setError(null)
    try {
      const res = await e.git.commit(rootPath, msg, amend)
      if (!res?.success) {
        const errorMsg = res?.error || ''
        if (errorMsg.includes('Author identity unknown') || errorMsg.includes('tell me who you are')) {
          const identity = await prompts.ask((resolve) => setIdentityPrompt({ resolve }))
          if (identity) {
            const store = useStore.getState()
            store.setGitTask('Configuring Git Identity...')
            await e.git.setConfig(rootPath, identity.name, identity.email)
            // Retry commit
            const retryRes = await e.git.commit(rootPath, msg, amend)
            if (!retryRes?.success) {
              setError(retryRes?.error || 'Commit failed on retry')
              return
            }
          } else {
             return
          }
        } else {
          setError(errorMsg || 'Commit failed')
          return
        }
      }
      showToast(`Committed to ${gitStatus.branch || 'main'}`)
      const status = await e.git.status(rootPath)
      setGitStatus(status)
      return true
    } catch (err) {
      setError(err.message)
      console.error('[GitPanel] commit error:', err)
    } finally {
      setLoading((l) => ({ ...l, commit: false }))
      useStore.getState().setGitTask(null)
    }
  }, [staged.length, conflicts.length, rootPath, setGitStatus, gitStatus.branch, gitStatus.merging])

  const handleAction = useCallback(async (action) => {
    const e = window.electron
    if (!e || !rootPath) return
    const store = useStore.getState()
    const taskMsg = action.charAt(0).toUpperCase() + action.slice(1) + 'ing...'
    store.setGitTask(taskMsg)
    setLoading((l) => ({ ...l, [action]: true }))
    setError(null)
    try {
      let res = await runRemote(e.git, action, rootPath, gitAuth)

      if (!res?.success) {
        let errorMsg = res?.error || ''

        if (errorMsg.includes('not a git repository')) {
           setIsGitRepo(false)
           return
        }
        
        if (errorMsg === 'NO_REMOTE' && action === 'push') {
          const remoteUrl = await prompts.ask((resolve) => setRemotePrompt({ resolve }))
          if (remoteUrl) {
            store.setGitTask('Adding remote...')
            const addRes = await e.git.addRemote(rootPath, remoteUrl)
            if (!addRes.success) {
              setError(addRes.error || 'Failed to add remote repository')
              return
            }
            // Retry the push now that we have a remote!
            store.setGitTask('Retrying push...')
            const retryRes = await e.git.push(rootPath, false, gitAuth)
            if (!retryRes?.success) {
               errorMsg = retryRes.error || `Push failed on retry`
            } else {
              showToast(DONE.push)
              const status = await e.git.status(rootPath)
              setGitStatus(status)
              return
            }
          } else {
            return
          }
        }

        if (
          errorMsg.includes('Authentication failed') ||
          errorMsg.includes('could not read Username') ||
          errorMsg.includes('terminal prompts disabled') ||
          errorMsg.includes('Authorization') ||
          errorMsg.includes('Not Found') ||
          errorMsg.includes('credentials') ||
          errorMsg.includes('403') ||
          errorMsg.includes('Permission') ||
          errorMsg.includes('denied')
        ) {
          const newAuth = await prompts.ask((resolve) => setAuthPrompt({ action, resolve }))
          if (newAuth) {
            setGitAuth(newAuth)
            
            store.setGitTask(`Retrying ${action}...`)
              const retryRes = await runRemote(e.git, action, rootPath, newAuth)

              if (!retryRes?.success) {
                setError(retryRes.error || `${action} failed on retry`)
              } else {
                showToast(DONE[action])

                const status = await e.git.status(rootPath)
                setGitStatus(status)
              }
              return
            }
          }
        setError(errorMsg || `${action} failed (No details provided)`)
        return
      }

      // Action succeeded on first try
      showToast(DONE[action])

      const status = await e.git.status(rootPath)
      setGitStatus(status)
    } catch (err) {
      setError(err.message)
      console.error(`[GitPanel] ${action} error:`, err)
    } finally {
      setLoading((l) => ({ ...l, [action]: false }))
      store.setGitTask(null)
    }
  }, [rootPath, setGitStatus, gitAuth, gitStatus.branch, prompts])

  // Push, pull and fetch from the command palette
  const gitRequest = useStore((s) => s.gitRequest)
  useEffect(() => {
    if (!gitRequest) return
    useStore.setState({ gitRequest: null })
    if (rootPath) handleAction(gitRequest)
  }, [gitRequest, rootPath, handleAction])

  if (!rootPath) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center text-aeres-muted">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="opacity-40 mb-2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="15" y1="3" x2="15" y2="21"/></svg>
        <span className="text-xs">No project opened yet</span>
      </div>
    )
  }

  if (!isGitRepo) {
    return (
      <div className="flex h-full flex-col justify-between bg-[#0a0a0f] p-4 animate-in fade-in duration-300">
        <div className="flex-1 flex flex-col items-center justify-center text-center p-4">
          <div className="relative mb-4">
            <div className="absolute inset-0 bg-violet-600/10 blur-xl rounded-full" />
            <div className="relative flex items-center justify-center w-12 h-12 rounded-full border border-slate-800 bg-slate-900/80 text-slate-400">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 15V9a4 4 0 0 0-4-4H9"/><line x1="6" y1="9" x2="6" y2="15"/></svg>
            </div>
          </div>
          
          <h3 className="text-xs font-bold text-slate-200 tracking-wide mb-1">Source Control</h3>
          <p className="text-[12px] text-slate-400 max-w-[200px] leading-relaxed mb-4">
            This workspace folder is not currently a Git repository.
          </p>

          {error && (
            <div className="w-full mb-3 p-2 rounded bg-red-950/20 border border-red-900/30 text-red-400 text-[12px] text-left leading-normal">
              {error}
            </div>
          )}

          <form onSubmit={handleInitAndPush} className="w-full max-w-[200px] flex flex-col gap-2">
            <input 
              type="url" 
              name="remoteUrl" 
              placeholder="Remote URL (e.g. GitHub link)" 
              className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 text-xs text-white focus:border-violet-500 outline-none"
            />
            <button
              type="submit"
              disabled={initing}
              className="px-4 py-1.5 bg-violet-600 hover:bg-violet-500 text-white font-bold text-[12px] rounded transition-all shadow-lg shadow-violet-500/10 disabled:opacity-50 disabled:cursor-not-allowed tracking-wide cursor-pointer"
            >
              {initing ? 'Publishing...' : 'Initialize & Push'}
            </button>
            <button
              type="button"
              onClick={handleInitAndPush}
              disabled={initing}
              className="text-[12px] text-slate-500 hover:text-slate-300 underline mt-1"
            >
              Just initialize locally
            </button>
          </form>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      {/* Sync buttons (the panel title above already says Git) */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2">
        <span className="text-[12px] text-aeres-muted">Sync with GitHub</span>
        <div className="flex gap-1.5">
          {['fetch', 'pull', 'push'].map((action) => (
            <button
              key={action}
              type="button"
              onClick={() => handleAction(action)}
              disabled={loading[action]}
              className="aeres-sticker h-7 px-2.5 text-[12px] capitalize disabled:opacity-40"
            >
              {loading[action] ? (
                <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
              ) : action}
            </button>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2">
        <span className="text-[12px] text-aeres-muted">Keep secrets and build files out</span>
        <button
          type="button"
          onClick={handleSuggestGitignore}
          disabled={suggesting}
          title="Shows rules for .gitignore and why, then asks before adding them"
          className="aeres-sticker h-7 px-2.5 text-[12px] disabled:opacity-40"
        >
          {suggesting ? 'Checking...' : 'Suggest .gitignore rules'}
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 bg-red-950/40 border-b border-red-900/50 p-3 shrink-0">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-red-400 mt-0.5 shrink-0"><path d="M12 9v2M12 15h.01M22 12c0 5.523-4.477 10-10 10S2 17.523 2 12 6.477 2 12 2s10 4.477 10 10z"/></svg>
          <div className="flex-1 text-[12px] text-red-200 leading-relaxed font-mono whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
            {error}
          </div>
          <button aria-label="Hide this message" title="Hide this message" onClick={() => setError(null)} className="text-red-400 hover:text-red-300">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        {/* Branch */}
        <div className="relative border-b border-aeres-border bg-aeres-surface/20">
          <div className="flex items-center justify-between px-3 py-2">
            <button
              onClick={() => {
                setShowBranchDropdown(!showBranchDropdown)
                fetchBranches()
              }}
              className="flex items-center gap-1.5 text-xs font-medium text-aeres-text hover:text-aeres-violet transition-colors cursor-pointer"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-aeres-muted"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" y1="9" x2="6" y2="21"/></svg>
              <span>{gitStatus.branch || 'unknown'}</span>
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className={`opacity-60 transition-transform ${showBranchDropdown ? 'rotate-180' : ''}`}><polyline points="6 9 12 15 18 9"/></svg>
            </button>
            <button
              onClick={() => setCreatingBranch(!creatingBranch)}
              title="Create New Branch"
              className="text-aeres-muted hover:text-aeres-violet p-0.5 rounded transition cursor-pointer"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            </button>
          </div>

          {/* Create Branch Panel */}
          {creatingBranch && (
            <div className="px-3 pb-2.5 pt-1 border-t border-slate-800/40 flex gap-2 animate-in slide-in-from-top-2 duration-200">
              <input
                type="text"
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                placeholder="New branch name..."
                className="flex-1 bg-slate-900 border border-slate-800 rounded px-2 py-1 text-[12px] text-white focus:outline-none focus:border-aeres-violet"
              />
              <button
                onClick={async () => {
                  if (!newBranchName.trim()) return
                  try {
                    const res = await window.electron.git.createBranch(rootPath, newBranchName.trim(), true)
                    if (!res?.success) throw new Error(res?.error || 'Could not create the branch')
                    setNewBranchName('')
                    setCreatingBranch(false)
                    // Refresh branch name & list
                    const status = await window.electron.git.status(rootPath)
                    setGitStatus(status)
                    fetchBranches()
                  } catch (err) {
                    setError(err.message)
                  }
                }}
                className="px-2 py-1 bg-violet-600 hover:bg-violet-500 text-white text-[12px] rounded font-medium transition cursor-pointer"
              >
                Create
              </button>
            </div>
          )}

          {/* Branches Dropdown List */}
          {showBranchDropdown && (
            <div className="absolute left-0 right-0 top-full bg-slate-900/95 border-b border-aeres-border shadow-2xl z-20 max-h-48 overflow-y-auto animate-in fade-in duration-150">
              <div className="px-2.5 py-1 text-[12px] font-bold text-slate-500 border-b border-slate-800/40">Local Branches</div>
              {branchesInfo.local.map((b) => {
                const isCurrent = b === gitStatus.branch
                return (
                  <div
                    key={b}
                    onClick={async () => {
                      if (isCurrent) return
                      try {
                        const res = await window.electron.git.switchBranch(rootPath, b)
                        if (!res?.success) throw new Error(res?.error || 'Could not switch branch')
                        const status = await window.electron.git.status(rootPath)
                        setGitStatus(status)
                        setShowBranchDropdown(false)
                        fetchBranches()
                      } catch (err) {
                        setError(err.message)
                      }
                    }}
                    className={`flex items-center justify-between px-3 py-1.5 text-xs cursor-pointer transition-colors ${
                      isCurrent ? 'bg-violet-950/40 text-violet-400 font-semibold' : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    <span className="truncate">{b}</span>
                    {isCurrent && (
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" className="text-violet-400"><polyline points="20 6 9 17 4 12"/></svg>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <MergeConflict files={conflicts} merging={gitStatus.merging} onOpen={openConflict} onResolve={handleResolve} onAbort={handleAbortMerge} />

        {/* Staged */}
        <Section title={`Staged (${staged.length})`}>
          {staged.map((f) => (
            <FileRow
              key={f.path}
              file={f}
              color="text-green-400"
              actionIcon={<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>}
              actionTitle="Unstage"
              onAction={() => handleUnstage(f.path)}
              onClick={() => handleDiff(f.path, true)}
              isExpanded={diffFile === f.path}
            />
          ))}
        </Section>

        {/* Changes */}
        <Section title={`Changes (${changes.length})`}>
          {changes.map((f) => (
            <FileRow
              key={f.path}
              file={f}
              color="text-amber-400"
              actionIcon={<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>}
              actionTitle="Stage"
              onAction={() => handleStage(f.path)}
              onDiscard={() => handleDiscard(f)}
              onClick={() => handleDiff(f.path, false)}
              isExpanded={diffFile === f.path}
            />
          ))}
        </Section>

        {/* Untracked */}
        <Section title={`Untracked (${untracked.length})`}>
          {untracked.map((f) => (
            <FileRow
              key={f.path}
              file={f}
              color="text-red-400"
              actionIcon={<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>}
              actionTitle="Stage"
              onAction={() => handleStage(f.path)}
              onDiscard={() => handleDiscard(f)}
              onClick={async () => {
                if (diffFile === f.path) { setDiffFile(null); setDiffContent(''); return }
                try {
                  const content = await window.electron.fs.readFile(fullPath(f.path))
                  setDiffContent(content ? content.split('\n').map(l => `+${l}`).join('\n') : '+ (empty file)')
                  setDiffFile(f.path)
                } catch(e) {}
              }}
              isExpanded={diffFile === f.path}
            />
          ))}
        </Section>

        {/* Diff preview */}
        {diffFile && diffContent && (
          <div className="border-t border-aeres-border bg-aeres-bg p-2">
            <pre className="max-h-40 overflow-auto text-[12px] leading-relaxed">
              {diffContent.split('\n').map((line, i) => (
                <div
                  key={i}
                  className={
                    line.startsWith('+') && !line.startsWith('+++')
                      ? 'text-green-400'
                      : line.startsWith('-') && !line.startsWith('---')
                      ? 'text-red-400'
                      : line.startsWith('@@')
                      ? 'text-aeres-accent'
                      : 'text-aeres-muted'
                  }
                >
                  {line}
                </div>
              ))}
            </pre>
          </div>
        )}
        <CommitGraph rootPath={rootPath} refreshKey={gitStatus} onAction={handleAction} loading={loading} />
      </div>

      {/* Commit panel */}
      <CommitInput
        onCommit={handleCommit}
        isLoading={loading.commit}
      />

      {remotePrompt && (
        <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-slate-900 border border-violet-500/40 rounded-xl p-4 w-full max-w-[250px] shadow-2xl">
            <h4 className="text-xs font-bold text-white mb-2">Connect Repository</h4>
            <p className="text-[12px] text-slate-400 mb-3">Where do you want to push this code? Enter your remote repository URL.</p>
            <form onSubmit={(e) => {
              e.preventDefault()
              const fd = new FormData(e.target)
              const url = fd.get('url')
              if (url) {
                remotePrompt.resolve(url)
                setRemotePrompt(null)
              }
            }} className="flex flex-col gap-2">
              <input name="url" type="url" placeholder="https://github.com/user/repo.git" required autoFocus className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 text-xs text-white focus:border-violet-500 outline-none" />
              <div className="flex gap-2 mt-2">
                <button type="button" onClick={() => { remotePrompt.resolve(null); setRemotePrompt(null) }} className="flex-1 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-[12px] rounded">Cancel</button>
                <button type="submit" className="flex-1 bg-violet-600 hover:bg-violet-500 text-white font-bold py-1.5 text-xs rounded transition-colors cursor-pointer">Connect</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {identityPrompt && (
        <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-slate-900 border border-violet-500/40 rounded-xl p-4 w-full max-w-[250px] shadow-2xl">
            <h4 className="text-xs font-bold text-white mb-2">Configure Git Identity</h4>
            <p className="text-[12px] text-slate-400 mb-3">Git needs to know who you are before you can commit.</p>
            <form onSubmit={(e) => {
              e.preventDefault()
              const fd = new FormData(e.target)
              const name = fd.get('name')
              const email = fd.get('email')
              if (name && email) {
                identityPrompt.resolve({ name, email })
                setIdentityPrompt(null)
              }
            }} className="flex flex-col gap-2">
              <input name="name" type="text" placeholder="Your Name" required autoFocus className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 text-xs text-white focus:border-violet-500 outline-none" />
              <input name="email" type="email" placeholder="you@example.com" required className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 text-xs text-white focus:border-violet-500 outline-none" />
              <div className="flex gap-2 mt-2">
                <button type="button" onClick={() => { identityPrompt.resolve(null); setIdentityPrompt(null) }} className="flex-1 bg-slate-800 hover:bg-slate-700 text-white font-medium py-1.5 text-xs rounded transition-colors cursor-pointer">Cancel</button>
                <button type="submit" className="flex-1 bg-violet-600 hover:bg-violet-500 text-white font-bold py-1.5 text-xs rounded transition-colors cursor-pointer">Save</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {authPrompt && (
        <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-slate-900 border border-violet-500/40 rounded-xl p-4 w-full max-w-[250px] shadow-2xl">
            <h4 className="text-xs font-bold text-white mb-2">Git Authentication</h4>
            <div className="text-[12px] text-slate-400 mb-3">
              <p>Please enter your credentials to retry {authPrompt.action}.</p>
              <p className="mt-1">
                Don't have a token?{' '}
                <a 
                  href="#"
                  onClick={(e) => {
                    e.preventDefault()
                    const url = 'https://github.com/settings/tokens/new?scopes=repo&description=Aeres%20IDE'
                    window.electron.auth.openExternal ? window.electron.auth.openExternal(url) : window.open(url, '_blank')
                  }}
                  className="text-violet-400 hover:text-violet-300 underline cursor-pointer"
                >
                  Generate one here
                </a>
              </p>
            </div>
            <form onSubmit={(e) => {
              e.preventDefault()
              const fd = new FormData(e.target)
              const username = fd.get('username')
              const token = fd.get('token')
              if (username && token) {
                authPrompt.resolve({ username, token })
                setAuthPrompt(null)
              }
            }} className="flex flex-col gap-2">
              <input name="username" type="text" placeholder="Username" required autoFocus className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 text-xs text-white focus:border-violet-500 outline-none" />
              <input name="token" type="password" placeholder="Personal Access Token / Password" required className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 text-xs text-white focus:border-violet-500 outline-none" />
              <div className="flex gap-2 mt-2">
                <button type="button" onClick={() => { authPrompt.resolve(null); setAuthPrompt(null) }} className="flex-1 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-[12px] rounded">Cancel</button>
                <button type="submit" className="flex-1 py-1.5 bg-violet-600 hover:bg-violet-500 text-white font-bold text-[12px] rounded">Authenticate</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

function Section({ title, children }) {
  return (
    <div>
      <div className="px-3 py-1 text-[12px] font-semibold text-aeres-muted">{title}</div>
      {children}
    </div>
  )
}

function FileRow({ file, color, actionIcon, actionTitle, onAction, onDiscard, onClick, isExpanded }) {
  const name = file.path.split(/[/\\]/).pop()
  return (
    <div className={`group flex cursor-pointer items-center gap-1 px-3 py-0.5 text-xs transition ${isExpanded ? 'bg-white/10' : 'hover:bg-white/5'}`} onClick={onClick}>
      <span className={`min-w-0 flex-1 truncate ${color}`}>{name}</span>
      <span className="text-[12px] text-aeres-muted truncate max-w-[100px]">{file.path}</span>
      {onDiscard && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onDiscard() }}
          title="Discard changes"
          className="ml-1 hidden h-5 w-5 items-center justify-center rounded text-aeres-muted hover:text-red-400 group-hover:flex"
        >
          <Undo2 size={13} />
        </button>
      )}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onAction() }}
        title={actionTitle}
        className="ml-1 hidden h-5 w-5 items-center justify-center rounded text-sm text-aeres-muted hover:text-aeres-violet group-hover:flex"
      >
        {actionIcon}
      </button>
    </div>
  )
}
