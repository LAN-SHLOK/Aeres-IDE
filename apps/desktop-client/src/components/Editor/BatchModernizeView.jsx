import { askUser } from '../../utils/ask.js'
import React, { useEffect, useRef, useState, useCallback } from 'react'
import { DiffEditor } from '@monaco-editor/react'
import { CheckCircle2, XCircle, Loader2, FileCode2, PlayCircle, AlertTriangle } from 'lucide-react'
import { applyWrittenContent, reportError } from '../../utils/fileActions.js'
import { samePath, sameText } from '../../utils/paths.js'
import { useStore } from '../../store.js'
import { uninstallPackage } from '../../utils/packages.js'
import { DONE_STATUSES, finishedStatus } from '../../utils/batchModernize.js'

export default function BatchModernizeView() {
  const batchState = useStore(s => s.batchModernizeState)
  const setBatchStatus = useStore(s => s.setBatchModernizeFileStatus)
  const cancelBatch = useStore(s => s.cancelBatchModernize)
  const setBatchState = useStore(s => s.setBatchModernizeState)
  const theme = useStore(s => s.theme)
  const editorSettings = useStore(s => s.editorSettings)
  const [activeFileIndex, setActiveFileIndex] = useState(0)
  
  const currentFile = batchState?.files[activeFileIndex]
  const isAllDone = batchState?.files.every(f => DONE_STATUSES.includes(f.status))

  // Background processing for the currently active file
  useEffect(() => {
    if (!batchState || !window.electron) return
    let isCancelled = false

    const processCurrentFile = async () => {
      const state = useStore.getState()
      if (!state.batchModernizeState) return
      
      const fileItem = state.batchModernizeState.files[activeFileIndex]
      if (!fileItem || fileItem.status !== 'pending') return
      
      try {
        setBatchStatus(activeFileIndex, 'modernizing')
        
        // 1. Read Original
        const originalContent = await window.electron.fs.readFile(fileItem.path)
        setBatchStatus(activeFileIndex, 'modernizing', { originalCode: originalContent, fixedCode: '' })

        // 2. Setup Promise to await stream completion for this file
        await new Promise((resolve) => {
          const onData = (chunk) => {
            if (isCancelled) {
              resolve()
              return
            }
            if (!chunk) return
            
            if (chunk.type === 'done' || chunk.type === 'no_deprecations') {
              const fixed = useStore.getState().batchModernizeState?.files[activeFileIndex]?.fixedCode
              const status = chunk.type === 'no_deprecations' ? 'unchanged' : finishedStatus(originalContent, fixed)
              setBatchStatus(activeFileIndex, status)
              // Nothing to decide for this file: go on with the next one
              if (status === 'unchanged' && activeFileIndex < useStore.getState().batchModernizeState.files.length - 1) {
                setActiveFileIndex((i) => (i === activeFileIndex ? i + 1 : i))
              }
              resolve()
            } else if (chunk.type === 'error') {
              setBatchStatus(activeFileIndex, 'error', { errorMsg: chunk.message || 'Error occurred' })
              resolve()
            } else if (chunk.type === 'code_chunk') {
              setBatchStatus(activeFileIndex, 'modernizing', { fixedCode: chunk.content })
            }
          }

          // 3. Start Analysis
          window.electron.analyze.modernize(originalContent, fileItem.path, onData, batchState?.depName).then(() => {
            const current = useStore.getState().batchModernizeState?.files[activeFileIndex]
            if (current && current.status === 'modernizing') {
              setBatchStatus(activeFileIndex, 'error', { errorMsg: 'Stream ended abruptly without data' })
            }
            resolve()
          }).catch(err => {
            setBatchStatus(activeFileIndex, 'error', { errorMsg: err.message })
            resolve()
          })
        })
      } catch (err) {
        if (!isCancelled) {
          console.error('[BatchModernize] error:', err)
          setBatchStatus(activeFileIndex, 'error', { errorMsg: err.message })
        }
      }
    }

    processCurrentFile()

    return () => { 
      isCancelled = true 
      const state = useStore.getState()
      const current = state.batchModernizeState?.files[activeFileIndex]
      if (current && current.status === 'modernizing') {
        state.setBatchModernizeFileStatus(activeFileIndex, 'pending')
      }
    }
  }, [batchState?.depName, activeFileIndex]) // Now depends on activeFileIndex

  const handleAccept = useCallback(async () => {
    if (!currentFile || !window.electron) return
    try {
      if (!currentFile.fixedCode) throw new Error('There is no new code to save.')
      const disk = await window.electron.fs.readFile(currentFile.path)
      const openTabState = useStore.getState().tabs.find(t => samePath(t.path, currentFile.path))
      if (!sameText(disk, currentFile.originalCode) || openTabState?.isDirty) {
        const replace = await askUser('This file was edited after the AI read it. Replace those edits with the AI version?')
        if (!replace) return
      }
      await window.electron.fs.writeFile(currentFile.path, currentFile.fixedCode)
      applyWrittenContent(currentFile.path, currentFile.fixedCode)
      setBatchStatus(activeFileIndex, 'accepted')
      if (activeFileIndex < batchState.files.length - 1) {
        setActiveFileIndex(i => i + 1)
      }
    } catch (err) {
      reportError(`Could not save ${currentFile.path}: ${err?.message || err}`)
    }
  }, [currentFile, activeFileIndex, batchState, setBatchStatus])

  const handleReject = useCallback(() => {
    setBatchStatus(activeFileIndex, 'rejected')
    if (activeFileIndex < batchState.files.length - 1) {
      setActiveFileIndex(i => i + 1)
    }
  }, [activeFileIndex, batchState, setBatchStatus])

  if (!batchState) return null

  return (
    <div className="flex h-full w-full bg-aeres-bg text-aeres-fg overflow-hidden">
      {/* Left Sidebar - Files List */}
      <div className="w-64 shrink-0 border-r border-aeres-border bg-aeres-surface flex flex-col h-full">
        <div className="p-3 border-b border-aeres-border bg-black/10">
          <h3 className="text-xs font-bold text-white mb-1 flex items-center gap-1.5">
            <span className="text-aeres-violet">⚡</span> Batch Modernize
          </h3>
          <p className={batchState.depName ? 'text-[12px] text-aeres-muted' : 'hidden'}>Dep: <span className="font-mono text-aeres-accent">{batchState.depName}</span></p>
        </div>
        
        <div className="flex-1 overflow-y-auto">
          {batchState.files.map((file, idx) => {
            const isActive = idx === activeFileIndex
            const isPending = file.status === 'pending'
            const isModernizing = file.status === 'modernizing'
            const isReview = file.status === 'review'
            const isAccepted = file.status === 'accepted'
            const isRejected = file.status === 'rejected'
            const isError = file.status === 'error'
            const isUnchanged = file.status === 'unchanged'

            return (
              <button
                key={file.path}
                onClick={() => setActiveFileIndex(idx)}
                className={`w-full flex items-center gap-2 px-3 py-2 text-left border-b border-aeres-border/50 transition-colors ${
                  isActive ? 'bg-aeres-violet/10 border-l-2 border-l-aeres-violet' : 'hover:bg-aeres-surface/80 border-l-2 border-l-transparent'
                }`}
              >
                <div className="shrink-0 flex items-center justify-center w-4 h-4">
                  {isPending && <PlayCircle size={12} className="text-aeres-muted" />}
                  {isModernizing && <Loader2 size={12} className="text-aeres-accent animate-spin" />}
                  {isReview && <FileCode2 size={12} className="text-amber-400" />}
                  {isAccepted && <CheckCircle2 size={12} className="text-green-500" />}
                  {isRejected && <XCircle size={12} className="text-red-500" />}
                  {isError && <AlertTriangle size={12} className="text-red-500" />}
                  {isUnchanged && <CheckCircle2 size={12} className="text-slate-500" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className={`text-[12px] truncate font-mono ${isActive ? 'text-white' : 'text-slate-300'}`}>
                    {file.path.split(/[\\/]/).pop()}
                  </div>
                  <div className="text-[12px] text-aeres-muted truncate">
                    {file.status.toUpperCase()}
                  </div>
                </div>
              </button>
            )
          })}
        </div>

        <div className="p-3 border-t border-aeres-border bg-black/10 flex flex-col gap-2">
           {isAllDone ? (
             <>
               {batchState.depName && <button 
                 onClick={async () => {
                   await uninstallPackage(batchState.depName)
                   cancelBatch()
                 }} 
                 className="w-full py-1.5 text-[12px] font-bold text-white bg-red-500/80 hover:bg-red-500 rounded transition flex items-center justify-center gap-1.5"
               >
                 Uninstall '{batchState.depName}' & Close
               </button>}
               <button onClick={cancelBatch} className="w-full py-1.5 text-[12px] font-bold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded transition">
                 Keep & Close
               </button>
             </>
           ) : (
             <button onClick={cancelBatch} className="w-full py-1.5 text-[12px] font-bold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded transition">
               Cancel Batch
             </button>
           )}
        </div>
      </div>

      {/* Main Diff Area */}
      <div className="flex-1 flex flex-col min-w-0 bg-aeres-surface">
        {/* Top Header */}
        <div className="h-10 border-b border-aeres-border bg-aeres-surface flex items-center justify-between px-4 shrink-0 shadow-sm z-10">
           <div className="text-xs font-mono text-slate-300 truncate">
             {currentFile ? currentFile.path : 'No file selected'}
           </div>
           
           {currentFile && currentFile.status === 'review' && (
             <div className="flex items-center gap-2">
               <button onClick={handleReject} className="flex items-center gap-1.5 px-3 py-1 rounded bg-red-500/20 text-red-400 hover:bg-red-500/30 transition text-[12px] font-bold">
                 <XCircle size={12} /> Reject
               </button>
               <button onClick={handleAccept} className="flex items-center gap-1.5 px-4 py-1 rounded bg-green-500/20 text-green-400 hover:bg-green-500/30 transition text-[12px] font-bold">
                 <CheckCircle2 size={12} /> Accept Change
               </button>
             </div>
           )}
           {currentFile && currentFile.status === 'accepted' && <span className="text-[12px] font-bold text-green-500 flex items-center gap-1"><CheckCircle2 size={12}/> ACCEPTED</span>}
           {currentFile && currentFile.status === 'rejected' && <span className="text-[12px] font-bold text-red-500 flex items-center gap-1"><XCircle size={12}/> REJECTED</span>}
           {currentFile && currentFile.status === 'unchanged' && <span className="text-[12px] font-bold text-slate-400 flex items-center gap-1"><CheckCircle2 size={12}/> No changes needed</span>}
        </div>

        {/* Diff Editor */}
        <div className="flex-1 min-h-0 relative">
          {currentFile && (currentFile.status === 'modernizing' || currentFile.status === 'review' || currentFile.status === 'accepted' || currentFile.status === 'rejected' || currentFile.status === 'unchanged') ? (
            <DiffEditor
              height="100%"
              original={currentFile.originalCode || ''}
              modified={currentFile.fixedCode || currentFile.originalCode || ''}
              language={currentFile.path.split('.').pop() === 'js' || currentFile.path.split('.').pop() === 'jsx' ? 'javascript' : currentFile.path.split('.').pop() === 'py' ? 'python' : 'typescript'}
              theme={theme?.includes('light') || theme === 'cutie-paper' ? 'vs' : 'vs-dark'}
              options={{
                readOnly: true,
                minimap: { enabled: false },
                fontSize: editorSettings.fontSize,
                fontFamily: editorSettings.fontFamily,
                lineHeight: editorSettings.lineHeight,
                renderSideBySide: true,
                fixedOverflowWidgets: true
              }}
            />
          ) : currentFile && currentFile.status === 'pending' ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-500">
               <PlayCircle size={32} className="mb-2 opacity-50" />
               <p className="text-xs">Waiting in queue...</p>
            </div>
          ) : currentFile && currentFile.status === 'error' ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-red-500">
               <AlertTriangle size={32} className="mb-2 opacity-50" />
               <p className="text-xs font-bold">Failed to process file</p>
               <p className="text-[12px] mt-1 text-red-400/70 max-w-sm text-center">{currentFile.errorMsg}</p>
            </div>
          ) : (
             <div className="absolute inset-0 flex items-center justify-center text-slate-500 text-xs">
               Select a file to view diff
             </div>
          )}

          {/* Loading Overlay */}
          {currentFile && currentFile.status === 'modernizing' && (
            <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px] flex flex-col items-center justify-center z-20 pointer-events-none">
               <Loader2 size={32} className="text-aeres-violet animate-spin mb-3" />
               <p className="text-sm font-bold text-white shadow-black drop-shadow-md">AI Modernizing Code...</p>
               <p className="text-[12px] text-slate-300 mt-1 shadow-black drop-shadow-md">Analyzing AST & applying migrations</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
