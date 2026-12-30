import React, { useState } from 'react'
import { applyWrittenContent } from '../../utils/fileActions.js'
import { samePath, sameText } from '../../utils/paths.js'
import { useStore } from '../../store'
import { CheckCircle, AlertTriangle, XCircle, Shield, Wrench, RefreshCw, Loader2 } from 'lucide-react'

export function HealthDashboard() {
  const { 
    rootPath, 
    healthScore, 
    healthIssues, 
    healthCoverage,
    isScanningHealth, 
    setHealthData, 
    setIsScanningHealth,
    backendUrl,
    setAgentMode,
    setActiveRightTab,
    setRightPanelOpen,
    openTab
  } = useStore()

  const [fixingIssues, setFixingIssues] = useState({})

  const handleScan = async () => {
    if (!rootPath) return
    setIsScanningHealth(true)
    
    try {
      const e = window.electron
      if (!e || !e.analyze || !e.analyze.healthScan) throw new Error('Backend bridge not found')
      const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Health Scan Timed Out (50s)')), 50000))
      const data = await Promise.race([e.analyze.healthScan({ root_path: rootPath }), timeoutPromise])
      if (data.error) throw new Error(data.error)
      setHealthData(data.health_score, data.issues || [], { read: data.files_read, total: data.files_total })
    } catch (error) {
      console.error("Health Scan Error:", error)
      // No score at all: a failed scan says nothing about the project
      setHealthData(null, [{ severity: 'warning', message: `The scan failed: ${error.message}`, file: 'System', suggested_fix: 'Open Settings > AI and press Test, then scan again.' }])
    } finally {
      setIsScanningHealth(false)
    }
  }

  const handleFixIssue = async (issue, index) => {
    if (!issue.file || issue.file === 'System') return;
    
    setFixingIssues(prev => ({ ...prev, [index]: true }))
    
    try {
      const e = window.electron
      if (!e?.rag?.agentEdit) throw new Error('Agent Edit not available')
      
      let absPath = issue.file;
      if (!absPath.includes(':') && !absPath.startsWith('/')) {
        absPath = `${rootPath}/${issue.file}`.replace(/\\/g, '/');
      }
      
      const fileContent = await e.fs.readFile(absPath)
      
      const instruction = `Please fix the following issue: ${issue.message}. Suggested fix: ${issue.suggested_fix}`
      
      const res = await e.rag.agentEdit({
        instruction: instruction,
        file_path: absPath,
        file_content: fileContent,
        root_path: rootPath || ''
      })
      
      if (res.action === 'edit' && res.new_content) {
        // Never write over edits made while the AI was working
        const openFile = useStore.getState().tabs.find(t => samePath(t.path, absPath))
        if (openFile?.isDirty || !sameText(await e.fs.readFile(absPath), fileContent)) {
          throw new Error('The file changed while the fix was being made. Save it and try again.')
        }
        // The user sees the change first and accepts or rejects it
        useStore.getState().setBatchModernizeState({
          depName: '', currentIndex: 0,
          files: [{ path: absPath, originalCode: fileContent, fixedCode: res.new_content, status: 'review' }],
        })
      } else {
        throw new Error(res.explanation || 'Failed to apply fix')
      }
    } catch (err) {
      console.error('Fix Issue Error:', err)
      useStore.getState().showToast(`The fix could not be made: ${err.message || 'unknown error'}`, 'error')
    } finally {
      setFixingIssues(prev => ({ ...prev, [index]: false }))
    }
  }

  // Determine score color
  let scoreColor = '#10b981' // Green
  let glowColor = 'rgba(16, 185, 129, 0.2)'
  if (healthScore !== null && healthScore < 50) {
    scoreColor = '#ef4444' // Red
    glowColor = 'rgba(239, 68, 68, 0.2)'
  } else if (healthScore !== null && healthScore < 80) {
    scoreColor = '#f59e0b' // Yellow
    glowColor = 'rgba(245, 158, 11, 0.2)'
  }

  const radius = 50;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = healthScore !== null ? circumference - (healthScore / 100) * circumference : circumference;

  return (
    <div className="flex flex-col h-full bg-aeres-bg text-white overflow-y-auto custom-scrollbar relative animate-fade-in">
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-aeres-border px-3 bg-aeres-surface/40 backdrop-blur-md sticky top-0 z-10">
        <span className="text-[11px] font-black uppercase tracking-widest text-aeres-muted flex items-center gap-1.5">
          <Shield size={14} className="text-aeres-violet font-bold" /> Project Health
        </span>
        <button 
          onClick={handleScan} 
          disabled={isScanningHealth || !rootPath}
          className={`rounded-full border-2 border-black px-2.5 py-0.5 text-[10px] font-extrabold uppercase transition shadow-[2px_2px_0px_#000] active:translate-x-[1px] active:translate-y-[1px] active:shadow-[1px_1px_0px_#000] cursor-pointer flex items-center gap-1 ${
            isScanningHealth 
              ? 'bg-aeres-violet/20 text-aeres-violet border-aeres-violet/30'
              : 'bg-aeres-surface text-white hover:bg-aeres-violet hover:text-black'
          }`}
          title="Scan Workspace"
        >
          <RefreshCw size={10} className={isScanningHealth ? 'animate-spin' : ''} /> 
          {isScanningHealth ? 'Scanning...' : 'Scan Workspace'}
        </button>
      </div>

      <div className="p-6 flex flex-col items-center justify-center gap-6">
        {/* Score Ring */}
        <div className="relative flex items-center justify-center">
          <div 
            className="absolute inset-0 rounded-full blur-2xl transition-all duration-1000"
            style={{ backgroundColor: healthScore !== null ? glowColor : 'transparent' }}
          />
          <svg width="140" height="140" className="transform -rotate-90 relative z-10 drop-shadow-[4px_4px_0px_rgba(0,0,0,0.5)]">
            <circle cx="70" cy="70" r={radius} stroke="rgba(255,255,255,0.05)" strokeWidth="12" fill="none" />
            <circle 
              cx="70" 
              cy="70" 
              r={radius} 
              stroke={scoreColor} 
              strokeWidth="12" 
              fill="none" 
              strokeDasharray={circumference} 
              strokeDashoffset={strokeDashoffset} 
              strokeLinecap="round"
              className="transition-all duration-1000 ease-out" 
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center z-20">
            {healthScore !== null ? (
              <>
                <span className="text-3xl font-black tracking-tighter" style={{ color: scoreColor }}>{healthScore}</span>
                <span className="text-[11px] font-black text-aeres-muted uppercase tracking-widest mt-1">Score</span>
              </>
            ) : (
              <span className="text-[11px] text-aeres-muted font-bold text-center px-4 uppercase tracking-wider leading-relaxed">Not<br/>Scanned</span>
            )}
          </div>
        </div>

        {/* Status Text */}
        <div className="text-center">
          <h3 className="text-xs font-black uppercase tracking-wider text-white">
            {healthScore === null ? 'Ready to Scan' : healthScore >= 80 ? 'Looking Good!' : healthScore >= 50 ? 'Needs Attention' : 'Critical Issues Found'}
          </h3>
          <p className="text-[11px] text-aeres-muted mt-1.5 max-w-[200px] leading-relaxed mx-auto">
            {healthScore === null ? 'Analyze your workspace for vulnerabilities and code smells.' : healthCoverage?.total > healthCoverage?.read ? `The AI read ${healthCoverage.read} of ${healthCoverage.total} files, the most important ones first. The rest was not checked.` : 'The AI read all source files.'}
          </p>
        </div>
      </div>

      {/* Issues List */}
      {healthIssues && healthIssues.length > 0 && (
        <div className="flex-1 p-4 space-y-4">
          <h4 className="text-[11px] font-black uppercase tracking-widest text-aeres-muted mb-2">Detected Issues</h4>
          {healthIssues.map((issue, idx) => {
            const isCritical = issue.severity === 'critical'
            const isWarning = issue.severity === 'warning'
            return (
              <div key={idx} className="bg-aeres-surface border-2 border-black rounded-xl p-4 transition-all hover:border-aeres-violet shadow-[4px_4px_0px_#000]">
                <div className="flex items-start gap-3">
                  <div className="mt-0.5">
                    {isCritical ? <XCircle className="w-4 h-4 text-red-500" /> : 
                     isWarning ? <AlertTriangle className="w-4 h-4 text-amber-500" /> : 
                     <CheckCircle className="w-4 h-4 text-aeres-violet" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-[11px] font-black uppercase tracking-widest ${isCritical ? 'text-red-400' : isWarning ? 'text-amber-400' : 'text-aeres-violet'}`}>
                        {issue.severity}
                      </span>
                      <span className="text-[11px] font-mono text-aeres-muted truncate" title={issue.file}>{issue.file.split('/').pop()}</span>
                    </div>
                    <p className="text-xs font-bold text-white mt-1.5 leading-snug">{issue.message}</p>
                    {issue.suggested_fix && (
                      <div className="mt-3 bg-black/40 rounded-md p-2.5 border border-aeres-border">
                        <p className="text-[11px] text-aeres-muted italic font-mono">"{issue.suggested_fix}"</p>
                      </div>
                    )}
                    {issue.file && issue.file !== 'System' && <div className="mt-3 flex justify-end">
                      <button 
                        onClick={() => handleFixIssue(issue, idx)}
                        disabled={fixingIssues[idx]}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border-2 border-black text-[11px] font-black uppercase transition-all shadow-[2px_2px_0px_#000] active:translate-x-[1px] active:translate-y-[1px] active:shadow-[1px_1px_0px_#000] ${fixingIssues[idx] ? 'bg-aeres-bg text-aeres-muted cursor-not-allowed' : 'bg-aeres-violet text-black hover:bg-white'}`}
                      >
                        {fixingIssues[idx] ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wrench className="w-3 h-3" />}
                        {fixingIssues[idx] ? 'Fixing...' : 'Fix Auto'}
                      </button>
                    </div>}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
      
      {healthScore !== null && healthIssues.length === 0 && (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-aeres-muted bg-aeres-bg">
          <div className="relative mb-4 hover:scale-105 transition-transform duration-300">
            <div className="absolute inset-0 bg-emerald-500/20 blur-xl rounded-full" />
            <div className="relative flex items-center justify-center w-14 h-14 rounded-2xl border-2 border-black bg-aeres-surface text-emerald-400 shadow-[2px_2px_0px_#000]">
              <CheckCircle size={28} />
            </div>
          </div>
          <h3 className="text-xs font-bold text-white uppercase tracking-wider mb-1">Nothing found</h3>
          <p className="text-[11px] text-aeres-muted max-w-[200px] leading-relaxed">
            The AI found no issues in the files it read.
          </p>
        </div>
      )}
    </div>
  )
}
