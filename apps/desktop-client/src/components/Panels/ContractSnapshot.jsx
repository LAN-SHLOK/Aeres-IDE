import { askUser } from '../../utils/ask.js'
import React, { useState, useEffect } from 'react'
import { applyWrittenContent, reportError, saveTab } from '../../utils/fileActions.js'
import { recordCalls } from '../../utils/contractRecorder.js'
import { useStore } from '../../store.js'
import { openTerminal } from '../../utils/terminalActions.js'
import { getTestFileName, getTestFrameworkName, detectTestCommand } from '../../utils/projectRunner.js'

// Language quality badge config
function QualityBadge({ callCount }) {
  if (callCount === 0) return (
    <span className="text-[11px] font-bold tracking-wider bg-slate-800 text-slate-400 px-1.5 py-0.5 rounded leading-none border border-slate-700/50">STATIC</span>
  )
  if (callCount < 5) return (
    <span className="text-[11px] font-bold bg-amber-900/40 text-amber-400 border border-amber-700/40 px-1.5 py-0.5 rounded leading-none">LOW ({callCount})</span>
  )
  return (
    <span className="text-[11px] font-bold bg-emerald-900/40 text-emerald-400 border border-emerald-700/40 px-1.5 py-0.5 rounded leading-none">HIGH ({callCount})</span>
  )
}

export default function ContractSnapshot() {
  const activeTabId = useStore((s) => s.activeTabId)
  const tabs = useStore((s) => s.tabs)
  const rootPath = useStore((s) => s.rootPath)
  const activeTab = tabs.find(t => t.id === activeTabId)
  const [summary, setSummary] = useState([])
  const [loading, setLoading] = useState(false)
  const [generating, setGenerating] = useState(null) // function name
  const [runningTest, setRunningTest] = useState(null) // function name
  const [offline, setOffline] = useState(false)
  const [framework, setFramework] = useState(null) // detected test framework

  async function fetchSummary() {
    if (!activeTab || !window.electron) return
    setLoading(true)
    try {
      const normalizedPath = activeTab.path.replace(/\\/g, '/')
      const res = await window.electron.analyze.contractSummary(normalizedPath)
      if (res?.error) {
        setOffline(true)
      } else {
        setSummary(Array.isArray(res) ? res : [])
        setOffline(false)
      }
    } catch (err) {
      console.error(err)
      setOffline(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchSummary()
    const int = setInterval(fetchSummary, 5000)
    return () => clearInterval(int)
  }, [activeTab?.path])

  // Detect test framework when tab changes
  useEffect(() => {
    if (!activeTab) return
    setFramework(getTestFrameworkName(activeTab.language))
  }, [activeTab?.language])

  // Test generation

  async function handleGenerate(fn) {
    if (!activeTab) return
    setGenerating(fn)
    try {
      let testCode = null

      // Try backend first
      if (window.electron?.analyze?.contractGenerate) {
        try {
          const normalizedPath = activeTab.path.replace(/\\/g, '/')
          const json = await window.electron.analyze.contractGenerate({
            file_path: normalizedPath,
            function_name: fn,
            language: activeTab.language
          })
          if (json?.tests && !json.error) {
            testCode = json.tests
          }
        } catch { /* backend offline, fall through to local generation */ }
      }

      // LLM Smart Fallback
      if (!testCode) {
        try {
          if (window.electron?.rag?.query) {
            const lang = activeTab.language || 'javascript'
            const fwk = getTestFrameworkName(lang)
            const prompt = `You are an expert testing agent. Generate a robust unit test for the function '${fn}' in ${lang} using ${fwk} based on its signature in the following code. Provide highly REALISTIC mock data and edge case payloads. Return ONLY the raw test code inside a markdown code block with no explanations.

CRITICAL REQUIREMENT FOR COMPILATION:
You MUST generate 100% complete, fully compiling test code with all required test frameworks and imports included at the top:
- Python: Include 'import pytest' and the correct import from your module.
- Go: Prepend 'package main' and 'import ("testing")' and write standard Test... functions.
- Rust: Include standard #[cfg(test)] mod tests { use super::*; #[test] ... }
- Java: Include JUnit 5 imports.
- Kotlin: Include JUnit 5 imports.
- C#: Include 'using Xunit;' namespace.
- C++: Include '#include <gtest/gtest.h>'.
- Ruby: Include 'require "rspec"' / RSpec.describe block.
- Swift: Include 'import XCTest' and @testable import.
- Lua: Include busted describe/it blocks.
- Elixir: Include 'use ExUnit.Case' in defmodule.
- Haskell: Include 'import Test.Hspec'.
- Scala: Include ScalaTest AnyFunSpec.
- R: Include 'library(testthat)' and test_that blocks.
- Nim: Include 'import unittest' and suite/test blocks.
- Zig: Include 'const testing = std.testing' and test blocks.
- Erlang: Include -include_lib("eunit/include/eunit.hrl").
- Clojure: Include (use 'clojure.test) and deftest.
- PowerShell: Include Pester Describe/It/Should blocks.
- Shell: Include bats @test blocks.
- F#: Include 'open Xunit' and [<Fact>] attributes.

Ensure the test file compiles immediately with no placeholders.`
            const res = await window.electron.rag.query(prompt, activeTab.content)
            if (res?.answer) {
              const match = res.answer.match(/```[\w]*\n([\s\S]*?)```/)
              if (match && match[1]) {
                testCode = match[1].trim()
              } else {
                testCode = res.answer.replace(/```[\w]*\n?/g, '').replace(/```/g, '').trim()
              }
              const commentPrefix = ['python', 'r', 'ruby', 'nim', 'shell', 'powershell', 'elixir', 'lua'].includes(activeTab.language) ? '#' : '//'
              testCode = `${commentPrefix} Auto-generated by Aeres AI — Smart Static Analysis Mock\n${testCode}`
            }
          }
        } catch (e) { throw new Error(`No calls are recorded for ${fn}(), and the AI could not write a test: ${e.message}`) }
      }

      if (!testCode) throw new Error('No test was made')

      // Derive test file name
      const testFileName = getTestFileName(activeTab.name, activeTab.language || 'javascript', activeTab.content || '')
      // Fix: use lastIndexOf to safely replace only the filename at the end of the path
      const nameIdx = activeTab.path.lastIndexOf(activeTab.name)
      const testFilePath = nameIdx >= 0
        ? activeTab.path.substring(0, nameIdx) + testFileName
        : activeTab.path.replace(activeTab.name, testFileName)

      // Save to filesystem
      if (window.electron?.fs?.writeFile) {
        if (await window.electron.fs.exists(testFilePath)) {
          const replace = await askUser(`${testFileName} already exists.\n\nOK: replace it with the new generated test.\nCancel: keep your file.`)
          if (!replace) return
        }
        await window.electron.fs.writeFile(testFilePath, testCode)
        applyWrittenContent(testFilePath, testCode)
      }

      // Resolve editor language
      const ext = testFileName.split('.').pop()
      const editorLanguage = _extToEditorLang(ext) || activeTab.language || 'javascript'

      // Open a new editor tab with the generated test
      const store = useStore.getState()
      store.openTab({
        name: testFileName,
        path: testFilePath,
        content: testCode,
        language: editorLanguage,
        isDirty: false
      })
      document.dispatchEvent(new CustomEvent('aeres:open-explorer'))
    } catch (err) {
      console.error('[ContractSnapshot] Generate failed:', err)
      const store = useStore.getState();
      store.appendOutputLog('error', `Failed to generate snapshot test: ${err.message}`);
      store.setActiveSidebarTab('output');
    } finally {
      setGenerating(null)
    }
  }

  /** Run the file once and remember the calls of its functions, to make tests from them. */
  async function handleRecord() {
    try {
      if (activeTab.isDirty && !(await saveTab(activeTab.id))) return
      await recordCalls(activeTab.path, rootPath)
    } catch (err) {
      reportError(`Could not record the run: ${err.message}`)
    }
  }

  // Run test in terminal

  async function handleRunTest(fn) {
    if (!activeTab || !window.electron) return
    setRunningTest(fn)
    try {
      const testFileName = getTestFileName(activeTab.name, activeTab.language || 'javascript', activeTab.content || '')
      // Fix: use lastIndexOf to safely replace only the filename at the end of the path
      const nameIdx = activeTab.path.lastIndexOf(activeTab.name)
      const testFilePath = nameIdx >= 0
        ? activeTab.path.substring(0, nameIdx) + testFileName
        : activeTab.path.replace(activeTab.name, testFileName)
      const cmd = await detectTestCommand(testFilePath, rootPath) || `echo "No test runner detected for ${activeTab.language}"`
      
      const slash = Math.max(activeTab.path.lastIndexOf('/'), activeTab.path.lastIndexOf('\\'))
      await openTerminal({ name: 'Test Runner', reuse: true, cwd: activeTab.path.slice(0, slash), command: cmd })
    } catch (err) {
      console.error('[ContractSnapshot] Run test failed:', err)
    } finally {
      setRunningTest(null)
    }
  }

  // Render

  if (!activeTab) return (
    <div className="p-8 text-center text-aeres-muted text-sm">Open a file to see observed behaviors.</div>
  )

  const lang = activeTab.language || 'unknown'

  return (
    <div className="flex flex-col h-full bg-aeres-bg">
      {/* Header */}
      <div className="p-3 border-b border-aeres-border flex justify-between items-center bg-aeres-surface/30">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-bold text-white uppercase tracking-wider">Contract Snapshots</h3>
          {summary.some(s => s.callCount > 0) && (
            <span className="text-[11px] bg-aeres-violet/30 text-aeres-violet px-1.5 py-0.5 rounded-full font-bold">
              {summary.reduce((acc, s) => acc + s.callCount, 0)} TOTAL CALLS
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {/* Framework badge */}
          {framework && (
            <span className="text-[11px] bg-aeres-surface text-aeres-violet border border-aeres-violet/30 px-1.5 py-0.5 rounded font-mono">
              {framework}
            </span>
          )}
          {activeTab.language === 'python' && rootPath && (
            <button
              onClick={handleRecord}
              title="Run this file and record the calls of its functions"
              className="text-[11px] font-bold px-2 py-0.5 rounded border border-emerald-700/40 text-emerald-400 hover:bg-emerald-900/40"
            >
              Record a run
            </button>
          )}
          <button onClick={fetchSummary} title="Refresh Observations" className="p-1 hover:text-white transition-colors text-aeres-muted">
            <svg className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
        </div>
      </div>

      {/* Offline warning */}
      {offline && (
        <div className="mx-2 my-2 p-3 rounded-lg border border-yellow-800/40 bg-yellow-950/20 text-yellow-500 text-[12px] leading-relaxed">
          <div className="flex gap-2">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="shrink-0 mt-0.5"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            <div>
              <span className="font-bold block mb-0.5">Observer Offline</span>
              Deep contract inspection sidecar is unreachable. Static analysis mode active — AI generation available.
            </div>
          </div>
        </div>
      )}

      {/* Function list */}
      <div className="flex-1 overflow-y-auto">
        {loading && summary.length === 0 ? (
          <div className="p-12 flex flex-col items-center justify-center space-y-3">
             <div className="w-8 h-8 rounded-full border-2 border-aeres-violet border-t-transparent animate-spin" />
             <span className="text-[11px] text-aeres-muted animate-pulse uppercase font-bold tracking-widest">Watching runtime artifacts...</span>
          </div>
        ) : summary.length === 0 ? (
          <div className="p-8 text-center text-aeres-muted text-xs">
            No functions detected yet. Run or debug your code, or check the file is a supported language.
          </div>
        ) : (
          <div className="p-2 space-y-2">
            {summary.map(s => {
              const testFileName = getTestFileName(activeTab.name, lang, activeTab.content || '')
              return (
                <div key={s.function} className="p-3 rounded-lg border border-aeres-border bg-aeres-surface/40 group hover:border-aeres-violet/50 transition-colors">
                  <div className="flex justify-between items-start mb-2">
                    <div className="flex flex-col gap-1 min-w-0">
                      <span className="text-xs font-mono text-white truncate max-w-[160px]" title={s.function}>{s.function}</span>
                      <span className="text-[11px] text-aeres-muted/70 truncate" title={testFileName}>→ {testFileName}</span>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0 ml-2">
                      <QualityBadge callCount={s.callCount} />
                      {s.edgeCases > 0 && (
                        <span className={`text-[11px] px-1.5 py-0.5 rounded leading-none ${s.callCount === 0 ? 'bg-slate-800/50 text-slate-500' : 'bg-aeres-amber/20 text-aeres-amber'}`}>
                          {s.callCount === 0 ? `${s.edgeCases} params` : `${s.edgeCases} edges`}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Action buttons */}
                  <div className="flex gap-1.5 mt-2">
                    <button
                      onClick={() => handleGenerate(s.function)}
                      disabled={generating === s.function}
                      className="flex-1 py-1.5 text-[11px] font-bold uppercase tracking-wider bg-aeres-border hover:bg-aeres-violet text-white transition-colors rounded shadow-sm disabled:opacity-50"
                    >
                      {generating === s.function ? '⏳ Generating...' : '⚡ Generate Test'}
                    </button>
                    <button
                      onClick={() => handleRunTest(s.function)}
                      disabled={runningTest === s.function}
                      title={`Run ${testFileName} in terminal`}
                      className="px-2.5 py-1.5 text-[11px] font-bold bg-emerald-900/30 hover:bg-emerald-700 text-emerald-400 hover:text-white border border-emerald-800/40 transition-colors rounded shadow-sm disabled:opacity-50"
                    >
                      {runningTest === s.function ? '⏳' : '▶'}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="p-3 bg-aeres-violet/5 border-t border-aeres-violet/20">
        <p className="text-[11px] text-aeres-violet/80 leading-relaxed italic">
          Python: press "Record a run", then make tests from the real calls. Without a recording, the AI writes the test from your code: check it before you trust it.
        </p>
      </div>
    </div>
  )
}

function _extToEditorLang(ext) {
  const m = {
    js: 'javascript', jsx: 'javascript',
    ts: 'typescript', tsx: 'typescript',
    py: 'python', go: 'go', rs: 'rust',
    cs: 'csharp', java: 'java', kt: 'kotlin',
    rb: 'ruby', php: 'php', cpp: 'cpp', c: 'cpp',
    dart: 'dart', swift: 'swift', lua: 'lua',
    ex: 'elixir', exs: 'elixir', hs: 'haskell',
    scala: 'scala', r: 'r', pl: 'perl',
    sh: 'shell', ps1: 'powershell', nim: 'nim',
    zig: 'zig', fs: 'fsharp', fsx: 'fsharp',
    clj: 'clojure', cljs: 'clojure', erl: 'erlang',
    bats: 'shell', t: 'perl',
  }
  return m[ext] || null
}
