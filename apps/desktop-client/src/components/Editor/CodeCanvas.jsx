import { registerMergeConflicts } from '../../utils/mergeConflicts.js'
import { explainPrompt } from '../../utils/explain.js'
import { registerLanguageFeatures } from '../../utils/languageFeatures.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Editor from '@monaco-editor/react'
import { Camera, Clipboard } from 'lucide-react'
import EditorTabs from './EditorTabs.jsx'
import { useStore } from '../../store.js'
import { openLiveServer, openTerminal } from '../../utils/terminalActions.js'
import { emmetHTML, emmetCSS, emmetJSX } from 'emmet-monaco-es'
import WelcomeScreen from './WelcomeScreen.jsx'
import BatchModernizeView from './BatchModernizeView.jsx'
import useTemporalLens from './TemporalLens.jsx'
import { requestCloseTab, saveTab, tabReadyToRun } from '../../utils/fileActions.js'
import { debugCommand, startDebugging, stopDebugging } from '../../utils/dapClient.js'
import { sameText } from '../../utils/paths.js'
import { applyOutsideText } from '../../utils/editorSync.js'
import { setting } from '../../utils/settingsDefaults.js'
import { useReducedMotion } from '../../utils/motion.js'

export default function CodeCanvas() {
  const tabs = useStore((s) => s.tabs)
  const activeTabId = useStore((s) => s.activeTabId)
  const setTabContent = useStore((s) => s.setTabContent)
  const editorSettings = useStore(s => s.editorSettings)
  const opt = (key) => setting(editorSettings, key)
  const reduceMotion = useReducedMotion()
  const isAeresMode = useStore(s => s.isAeresMode)
  const openTab = useStore(s => s.openTab)
  const batchModernizeState = useStore((s) => s.batchModernizeState)

  //  Keyboard Shortcuts & IPC
  const installedExtensions = useStore((s) => s.installedExtensions || [])
  const disabledExtensions = useStore((s) => s.disabledExtensions || [])

  // Modernize state
  const setModernizeState = useStore((s) => s.setModernizeState)
  const appendFixedCode = useStore((s) => s.appendFixedCode)
  const activeTerminalId = useStore((s) => s.activeTerminalId)
  const typewriterMode = useStore((s) => s.typewriterMode)
  const zenMode = useStore((s) => s.zenMode)
  const theme = useStore((s) => s.theme)

  const activeTab = tabs.find((t) => t.id === activeTabId)
  const isHTML = activeTab?.name?.toLowerCase().endsWith('.html') || activeTab?.name?.toLowerCase().endsWith('.htm')
  const [localContent, setLocalContent] = useState('')
  const editorRef = useRef(null)
  const monacoRef = useRef(null)
  const vimStatusRef = useRef(null)
  const lastOnChangeValue = useRef('')
  const applyingExternal = useRef(false)
  const highlightDecorationsRef = useRef([])
  const [editorLoaded, setEditorLoaded] = useState(false)
  const showTemporal = useStore((s) => s.showTemporal)

  const [editorInstance, setEditorInstance] = useState(null)
  useTemporalLens(editorInstance, activeTab?.path, showTemporal && editorLoaded)

  const [contextMenu, setContextMenu] = useState({ visible: false, x: 0, y: 0 })
  const [codeSnapData, setCodeSnapData] = useState({ visible: false, code: '', fileName: '' })
  const [activePeekSubmenu, setActivePeekSubmenu] = useState(false)

  // Sync editor value when activeTab.content changes externally (e.g. from AI)
  useEffect(() => {
    if (!editorLoaded || !activeTab) return
    const model = editorRef.current?.getModel()
    // Read the live value: typing updates the store at once, so any difference is an outside change
    const live = useStore.getState().tabs.find((t) => t.id === activeTab.id)
    if (!model || live?.content === undefined || sameText(model.getValue(), live.content)) return

    applyingExternal.current = true
    try {
      applyOutsideText(model, live.content)
    } finally {
      applyingExternal.current = false
    }
  }, [activeTab?.id, activeTab?.content, activeTab?.path, editorLoaded, editorInstance])

  useEffect(() => {
    const hideMenu = () => {
      setContextMenu({ visible: false, x: 0, y: 0 })
      setActivePeekSubmenu(false)
    }
    window.addEventListener('click', hideMenu)
    return () => window.removeEventListener('click', hideMenu)
  }, [])

  useEffect(() => {
    if (activeTab) setLocalContent(activeTab.content || '')
  }, [activeTab?.id, activeTab?.content])

  // Dynamic Monaco Theme Definitions (Maps 1-to-1 to Aeres Custom HSL themes)
  useEffect(() => {
    const monaco = monacoRef.current
    if (!monaco) return

    const themeColors = {
      'cutie-dark': { background: '#130f26', foreground: '#fffdf9' },
      'cutie-light': { background: '#fdfbf7', foreground: '#32283c' },
      'cutie-paper': { background: '#ffffff', foreground: '#111111' },
      'cutie-contrast': { background: '#000000', foreground: '#ffffff' },
      dark: { background: '#020617', foreground: '#f1f5f9' },
      cyberpunk: { background: '#050508', foreground: '#00ffff' },
      nord: { background: '#1b222d', foreground: '#d8dee9' },
      retro: { background: '#0c0f0d', foreground: '#33ff33' },
      solarized: { background: '#001b22', foreground: '#839496' },
      amethyst: { background: '#0f0b1b', foreground: '#faf5ff' },
      aeres: { background: '#120e24', foreground: '#fffdf9' }
    }
    // Code colours of the Cutie family. Comments are 4.5:1 or more; line numbers 3:1 or more
    const cutieCode = {
      'cutie-dark': { comment: '8e85aa', keyword: 'ffb3c1', string: '6ee7b7', number: 'fef08a', cursor: '#ffb3c1', line: '#7b6fa0', lineActive: '#d8b4fe' },
      'cutie-light': { comment: '6f6479', keyword: '9333ea', string: '047857', number: 'b45309', cursor: '#e0577a', line: '#8f8499', lineActive: '#7a35c9' },
      'cutie-paper': { comment: '5c5466', keyword: '7e22ce', string: '065f46', number: '92400e', cursor: '#000000', line: '#6e6458', lineActive: '#111111' },
      'cutie-contrast': { comment: 'c9c1dd', keyword: 'ffc2d1', string: '86efac', number: 'fde68a', cursor: '#ffe066', line: '#a99fc9', lineActive: '#ffffff' },
    }

    Object.entries(themeColors).forEach(([themeId, config]) => {
      const c = cutieCode[themeId]
      monaco.editor.defineTheme(themeId, {
        base: themeId === 'cutie-light' || themeId === 'cutie-paper' ? 'vs' :
         themeId === 'cutie-contrast' ? 'hc-black' : 'vs-dark',
        inherit: true,
        rules: [
          { token: 'comment', foreground: c ? c.comment : themeId === 'aeres' ? '8e85aa' : '6272a4', fontStyle: 'italic' },
          { token: 'keyword', foreground: c ? c.keyword : themeId === 'retro' ? '33ff33' : themeId === 'cyberpunk' ? 'ff007f' : themeId === 'aeres' ? 'ffb3c1' : 'a855f7', fontStyle: 'bold' },
          { token: 'string', foreground: c ? c.string : themeId === 'retro' ? '00ff00' : themeId === 'aeres' ? '6ee7b7' : '50fa7b' },
          { token: 'number', foreground: c ? c.number : themeId === 'aeres' ? 'fef08a' : 'b5cea8' }
        ],
        colors: {
          'editor.background': config.background,
          'editor.foreground': config.foreground,
          'editorCursor.foreground': c ? c.cursor : themeId === 'aeres' ? '#ffb3c1' : config.foreground,
          'editor.lineHighlightBackground': config.background + '20',
          'editorLineNumber.foreground': c ? c.line : themeId === 'aeres' ? '#4a3f68' : '#4b5563',
          'editorLineNumber.activeForeground': c ? c.lineActive : themeId === 'aeres' ? '#d8b4fe' : '#7c3aed'
        }
      })
    })

    // Force Monaco to re-draw active theme
    monaco.editor.setTheme(theme || 'dark')
  }, [theme, editorLoaded])

  useEffect(() => {
    const editor = editorRef.current
    if (editor && editorLoaded) {
      editor.updateOptions({
        fontFamily: editorSettings.fontFamily,
        fontSize: editorSettings.fontSize,
        lineHeight: editorSettings.lineHeight,
        tabSize: editorSettings.tabSize,
        wordWrap: editorSettings.wordWrap,
        minimap: { enabled: !zenMode && editorSettings.minimap },
        cursorSurroundingLines: typewriterMode ? 999 : 0,
        cursorSurroundingLinesStyle: 'all',
        scrollBeyondLastLine: true,
      })
    }
  }, [editorSettings, editorLoaded, typewriterMode, zenMode])

  const triggerMonacoAction = (actionId) => {
    const editor = editorRef.current
    if (!editor) return
    editor.focus()
    editor.trigger('contextmenu', actionId)
  }

  const getSelectedTextOrAll = () => {
    const editor = editorRef.current
    if (!editor) return ''
    const selection = editor.getSelection()
    const model = editor.getModel()
    if (!model) return ''
    if (selection && !selection.isEmpty()) {
      return model.getValueInRange(selection)
    }
    return model.getValue()
  }

  const handleCut = useCallback(async () => {
    const editor = editorRef.current
    if (!editor) return
    editor.focus()
    const selection = editor.getSelection()
    const model = editor.getModel()
    if (selection && !selection.isEmpty() && model) {
      const text = model.getValueInRange(selection)
      await navigator.clipboard.writeText(text)
      editor.executeEdits('clipboard', [{
        range: selection,
        text: '',
        forceMoveMarkers: true
      }])
    }
  }, [])

  const handleCopy = useCallback(async () => {
    const editor = editorRef.current
    if (!editor) return
    editor.focus()
    const text = getSelectedTextOrAll()
    if (text) {
      await navigator.clipboard.writeText(text)
    }
  }, [activeTab])

  const handlePaste = useCallback(async () => {
    const editor = editorRef.current
    if (!editor) return
    editor.focus()
    try {
      const text = await navigator.clipboard.readText()
      const selection = editor.getSelection()
      if (selection) {
        editor.executeEdits('clipboard', [{
          range: selection,
          text: text,
          forceMoveMarkers: true
        }])
      }
    } catch (err) {
      console.warn('Native paste failed, falling back to Monaco:', err)
      editor.trigger('keyboard', 'paste')
    }
  }, [])

  const handleCodeSnap = () => {
    const code = getSelectedTextOrAll()
    setCodeSnapData({
      visible: true,
      code: code || '// Highlight some code to snap!',
      fileName: activeTab ? activeTab.name : 'index.js'
    })
  }

  // Through the store, which opens the chat: a request sent while the chat was closed
  // used to go nowhere
  const askChat = (kind, text = '') => useStore.getState().requestChat({ kind, text })

  const handleAddFileToChat = () => {
    if (!activeTab) return
    askChat('add', activeTab.name)
  }

  const handleReview = () => {
    if (!activeTab) return
    const sel = getSelectedTextOrAll()
    const prompt = sel.length < 200 
      ? `Review this file for bugs, quality issues, or refactoring: @${activeTab.name}`
      : `Review this specific code snippet for bugs, quality issues, or refactoring:\n\`\`\`${activeTab.language || 'javascript'}\n${sel}\n\`\`\``
    askChat('agent', prompt)
  }

  const handleOpenInlineChat = () => {
    askChat('focus')
  }

  const handleExplain = () => {
    if (!activeTab) return
    const editor = editorRef.current
    const range = editor?.getSelection()
    const selected = range && !range.isEmpty() ? editor.getModel()?.getValueInRange(range) : ''
    askChat('chat', explainPrompt(activeTab, selected))
  }


  // Ctrl+W to close tab
  const breakpoints = useStore((s) => s.breakpoints[activeTab?.path] || [])
  const decorationIds = useRef([])

  useEffect(() => {
    const editor = editorRef.current
    const monaco = monacoRef.current
    if (!editor || !monaco || !activeTab) return
    const decs = (breakpoints || []).map(bp => ({
      range: new monaco.Range(bp.line, 1, bp.line, 1),
      options: {
        isWholeLine: false,
        glyphMarginClassName: 'aeres-breakpoint-gutter',
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
      }
    }))
    decorationIds.current = editor.deltaDecorations(decorationIds.current, decs)
  }, [breakpoints, editorLoaded, activeTab])

  // Show a place that was asked for once (Go to Definition, search, a breakpoint). A plain tab
  // switch has no jump, so the editor keeps where you were in that file (UI-27).
  useEffect(() => {
    const editor = editorRef.current
    const jump = activeTab?.jump
    if (!editor || !jump || !editorLoaded) return
    const tabId = activeTab.id

    let attempts = 0
    let timer = null
    const tryScroll = () => {
      const model = editor.getModel()
      if (model && model.getLineCount() >= jump.line) {
        const column = Math.min(jump.column || 1, model.getLineMaxColumn(jump.line))
        editor.revealLineInCenter(jump.line)
        editor.setPosition({ lineNumber: jump.line, column })
        useStore.setState({ cursorLine: jump.line, cursorColumn: column })
        editor.focus()
        // Done: switching back to this tab later must not jump again
        const live = useStore.getState().tabs.find((t) => t.id === tabId)
        if (live?.jump?.at === jump.at) useStore.getState().updateTab(tabId, { jump: undefined })
      } else if (attempts < 10) {
        attempts++
        timer = setTimeout(tryScroll, 50)
      }
    }
    tryScroll()
    return () => clearTimeout(timer)
  }, [activeTab?.id, activeTab?.jump?.at, editorLoaded])

  useEffect(() => {
    const editor = editorRef.current
    if (editor && editorLoaded) {
      const pos = editor.getPosition()
      if (pos) {
        useStore.setState({ cursorLine: pos.lineNumber, cursorColumn: pos.column })
      } else {
        useStore.setState({ cursorLine: 1, cursorColumn: 1 })
      }
    }
  }, [activeTabId, editorLoaded])

  // Custom highlights
  useEffect(() => {
    const editor = editorRef.current
    const monaco = monacoRef.current
    if (!editor || !monaco || !activeTab?.highlightLines || !editorLoaded) {
      if (editor && highlightDecorationsRef.current.length > 0) {
        highlightDecorationsRef.current = editor.deltaDecorations(highlightDecorationsRef.current, [])
      }
      return
    }

    const decs = activeTab.highlightLines.map(line => ({
      range: new monaco.Range(line, 1, line, 1),
      options: {
        isWholeLine: true,
        className: 'aeres-deprecated-highlight',
        linesDecorationsClassName: 'aeres-deprecated-margin',
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
      }
    }))
    highlightDecorationsRef.current = editor.deltaDecorations(highlightDecorationsRef.current, decs)
  }, [activeTab?.id, activeTab?.highlightLines, editorLoaded])

    const documentVersions = useRef({})

    const handleChange = useCallback(
      (value) => {
        setLocalContent(value || '')
        lastOnChangeValue.current = value || ''

        if (activeTabId) {
          // Text pushed in from the store is not a user edit
          if (!applyingExternal.current) {
            setTabContent(activeTabId, value || '')
          }
          
          // --- Real-time LSP Synchronization ---
          const tab = useStore.getState().tabs.find(t => t.id === activeTabId)
          if (tab && window.electron?.lsp) {
            const uri = `file:///${tab.path.replace(/\\/g, '/')}`
            const activeLang = tab.language === 'javascriptreact' ? 'javascript' : tab.language === 'typescriptreact' ? 'typescript' : tab.language
            documentVersions.current[uri] = (documentVersions.current[uri] || 1) + 1
            
            window.electron.lsp.notify(activeLang, 'textDocument/didChange', {
              textDocument: { uri, version: documentVersions.current[uri] },
              contentChanges: [{ text: value || '' }]
            })
          }
        }
      },
      [activeTabId, setTabContent]
    )



  const handleOpenLiveServer = useCallback(async () => {
    if (!activeTab || !window.electron) return
    const name = activeTab.name.toLowerCase()
    const store = useStore.getState()
    if (!name.endsWith('.html') && !name.endsWith('.htm')) {
      store.appendOutputLog('error', 'Live Server only works with HTML files.')
      store.showOutputPanel()
      return
    }
    openLiveServer(activeTab.path, activeTab.name)
  }, [activeTab])

  const handleRunFile = useCallback(async () => {
    if (!activeTab || !window.electron) return

    // Run what is on screen, not the last saved version. Saving can give the tab a new path
    // (a new file or the Editor Playground asks for a name), so run the tab as it is now (RUN-35).
    const tab = await tabReadyToRun(activeTab.id)
    if (!tab) return

    // Import runner utility dynamically to keep CodeCanvas light
    const { detectFileCommand, detectProjectCommand } = await import('../../utils/projectRunner.js')
    const store = useStore.getState()
    
    let cmd = await detectFileCommand(tab.path, tab.content ?? localContent)
    
    // Special handling for JSX or if file detection failed but we are in a project
    if (!cmd || tab.language === 'javascript' && tab.path.endsWith('.jsx')) {
      const projectCmd = await detectProjectCommand(store.rootPath)
      if (projectCmd) {
        cmd = projectCmd
      } else if (tab.path.endsWith('.jsx') || tab.path.endsWith('.tsx')) {
        const store = useStore.getState();
        store.appendOutputLog('error', 'JSX files cannot be run directly. Please open a project with a package.json to run this component.');
        store.showOutputPanel();
        return
      }
    }

    if (!cmd) return
    
    if (cmd === 'open-browser' || cmd === 'live-server') {
      openLiveServer(tab.path, tab.name)
      return
    }

    // Every run gets its own terminal tab
    openTerminal({ name: `Run: ${tab.name}`, command: cmd })
  }, [activeTab, localContent])

  useEffect(() => {
    const editor = editorRef.current
    const monaco = monacoRef.current
    if (!editor || !monaco || !editorLoaded) return

    const handleDebugStart = async () => {
      if (!activeTab || !window.electron) return
      useStore.setState({ activeSidebarTab: 'debug' })
      startDebugging(activeTab)
    }

    const handleDebugStop = () => stopDebugging()
    const handleDebugStepOver = () => debugCommand('next')
    const handleDebugStepInto = () => debugCommand('stepIn')
    const handleDebugStepOut = () => debugCommand('stepOut')

    // Commands from commands.js
    const events = [
      { name: 'aeres:editor-cut', handler: handleCut },
      { name: 'aeres:editor-copy', handler: handleCopy },
      { name: 'aeres:editor-paste', handler: handlePaste },
      { name: 'aeres:debug-start', handler: handleDebugStart },
      { name: 'aeres:debug-stop', handler: handleDebugStop },
      { name: 'aeres:debug-step-over', handler: handleDebugStepOver },
      { name: 'aeres:debug-step-into', handler: handleDebugStepInto },
      { name: 'aeres:debug-step-out', handler: handleDebugStepOut },
      { name: 'aeres:open-live-server', handler: handleOpenLiveServer },
      { name: 'aeres:run-active-file', handler: handleRunFile },
      { name: 'aeres:modernize', handler: () => {
          if (!activeTab || !activeTab.path) return
          useStore.getState().setBatchModernizeState({
            depName: '',
            files: [{ path: activeTab.path, originalCode: '', fixedCode: '', status: 'pending' }],
            currentIndex: 0
          })
      } }
    ]

    events.forEach(e => {
      window.addEventListener(e.name, e.handler)
      document.addEventListener(e.name, e.handler)
    })

    return () => {
      events.forEach(e => {
        window.removeEventListener(e.name, e.handler)
        document.removeEventListener(e.name, e.handler)
      })
    }
  }, [editorLoaded, activeTab, activeTabId, localContent, handleCut, handleCopy, handlePaste, handleRunFile, handleOpenLiveServer])


  // Diagnostics come from the LSP listener in App.jsx
  const fileDiagnostics = useStore(s => activeTab?.path ? s.diagnostics[activeTab.path] : null)

  // Apply LSP Diagnostics to Monaco
  useEffect(() => {
    if (!activeTab?.path || !editorLoaded || !window.electron?.lsp) return
    const editor = editorRef.current
    if (!editor) return

    const uri = `file:///${activeTab.path.replace(/\\/g, '/')}`
    documentVersions.current[uri] = 1
    const activeLang = activeTab.language === 'javascriptreact' ? 'javascript' : activeTab.language === 'typescriptreact' ? 'typescript' : activeTab.language

    window.electron.lsp.notify(activeLang, 'textDocument/didOpen', {
      textDocument: { 
        uri, 
        languageId: activeTab.language, 
        version: documentVersions.current[uri], 
        text: editor.getModel()?.getValue() || ''
      }
    })
  }, [activeTab?.path, activeTab?.language, editorLoaded])

  const autoSave = editorSettings.autoSave || 'afterDelay'
  const autoSaveDelay = setting(editorSettings, 'autoSaveDelay')
  useEffect(() => {
    if (autoSave !== 'onFocusChange' && autoSave !== 'onWindowChange') return
    const saveAll = () => {
      for (const tab of useStore.getState().tabs) if (tab.isDirty) saveTab(tab.id, { auto: true })
    }
    window.addEventListener('blur', saveAll)
    const onLeave = autoSave === 'onFocusChange' ? editorRef.current?.onDidBlurEditorWidget(saveAll) : null
    return () => { window.removeEventListener('blur', saveAll); onLeave?.dispose() }
  }, [autoSave, editorLoaded])

  // Auto Save: covers every edited tab, so switching tabs never cancels a save
  useEffect(() => {
    if (autoSave !== 'afterDelay' || !window.electron || !tabs.some((t) => t.isDirty && !t.conflict)) return
    const timeoutId = setTimeout(() => {
      for (const tab of useStore.getState().tabs) {
        if (tab.isDirty) saveTab(tab.id, { auto: true })
      }
    }, autoSaveDelay)
    return () => clearTimeout(timeoutId)
  }, [tabs, autoSave, autoSaveDelay])

  useEffect(() => {
    const editor = editorRef.current
    const monaco = monacoRef.current
    if (!editor || !monaco || !activeTab?.path || !editorLoaded) return
    const model = editor.getModel()
    if (!model) return

    const markers = (fileDiagnostics || []).map(d => {
      let severity = monaco.MarkerSeverity.Error
      if (d.severity === 'warning') severity = monaco.MarkerSeverity.Warning
      else if (d.severity === 'info') severity = monaco.MarkerSeverity.Info

      return {
        startLineNumber: d.line,
        startColumn: d.startColumn || 1,
        endLineNumber: d.endLine || d.line,
        endColumn: d.endColumn || 1000,
        message: d.message,
        severity: severity,
        source: 'LSP'
      }
    })
    
    monaco.editor.setModelMarkers(model, 'aeres-lsp', markers)
  }, [activeTab?.path, fileDiagnostics, editorLoaded])

  // Git Blame annotation for the current line
  const hasGitLens = installedExtensions.includes('gitlens-elite') && !disabledExtensions.includes('gitlens-elite')
  useEffect(() => {
    const editor = editorRef.current
    const monaco = monacoRef.current
    if (!hasGitLens || !editor || !monaco || !activeTab?.path || !editorLoaded) return

    let cancelled = false
    let timer = null
    let decorations = []
    const filePath = activeTab.path

    const showBlame = () => {
      clearTimeout(timer)
      timer = setTimeout(async () => {
        // Runs after the cursor event: Monaco forbids changing decorations inside it
        decorations = editor.deltaDecorations(decorations, [])
        const line = editor.getPosition()?.lineNumber
        const rootPath = useStore.getState().rootPath
        if (!line || !rootPath || !window.electron?.git?.blameLine) return
        try {
          const blame = await window.electron.git.blameLine(rootPath, filePath, line)
          if (cancelled || !blame || editor.getPosition()?.lineNumber !== line) return
          const date = new Date(blame.time * 1000).toLocaleDateString()
          const endColumn = editor.getModel().getLineMaxColumn(line)
          decorations = editor.deltaDecorations(decorations, [{
            range: new monaco.Range(line, endColumn, line, endColumn),
            options: {
              showIfCollapsed: true,
              after: {
                content: `    ${blame.author}, ${date} • ${blame.summary}`,
                inlineClassName: 'text-slate-500 italic text-[12px] opacity-40 ml-4 pointer-events-none select-none'
              }
            }
          }])
        } catch (err) {
          console.warn('[GitBlame] Unavailable:', err)
        }
      }, 400)
    }

    showBlame()
    const disposable = editor.onDidChangeCursorPosition(showBlame)
    return () => {
      cancelled = true
      clearTimeout(timer)
      disposable.dispose()
      if (editor.getModel()) editor.deltaDecorations(decorations, [])
    }
  }, [activeTab?.path, hasGitLens, editorLoaded])

  // Vim Mode extension
  const hasVim = installedExtensions.includes('vim-mode') && !disabledExtensions.includes('vim-mode')
  useEffect(() => {
    if (!hasVim || !editorInstance || !monacoRef.current) return
    let cancelled = false
    let vim = null
    window.monaco = monacoRef.current // read by utils/monacoGlobal.js
    import('monaco-vim').then((mod) => {
      if (cancelled) return
      const initVimMode = mod.initVimMode || mod.default?.initVimMode
      vim = initVimMode(editorInstance, vimStatusRef.current)
    }).catch((err) => console.error('[Vim] Failed to start:', err))
    return () => {
      cancelled = true
      vim?.dispose()
    }
  }, [hasVim, editorInstance])

  if (batchModernizeState) {
    return <BatchModernizeView />
  }

  if (!activeTab) {
    return (
      <div className="flex h-full flex-col">
        {tabs.length > 0 && <EditorTabs />}
        <WelcomeScreen />
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <EditorTabs />

      {/* Toolbar */}
      <div className="flex h-8 shrink-0 items-center gap-3 border-b border-aeres-border bg-aeres-surface px-3">
        <span className="truncate text-[12px] text-aeres-muted" title={activeTab.path}>
          {(activeTab.path || activeTab.name || 'Untitled').split(/[/\\]/).slice(-2).join('/')}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleRunFile}
            title="Run File"
            className="flex h-6 w-6 items-center justify-center rounded text-green-500 hover:bg-green-500/10 transition"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
          </button>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('aeres:debug-start'))}
            title="Debug File"
            className="flex h-6 w-6 items-center justify-center rounded text-blue-400 hover:bg-blue-400/10 transition"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2v2M7.88 4.88l1.41 1.41M16.12 4.88l-1.41 1.41M4.88 7.88l1.41 1.41M19.12 7.88l-1.41 1.41M2 12h2M20 12h2M4.88 16.12l1.41-1.41M19.12 16.12l-1.41-1.41M7.88 19.12l1.41-1.41M16.12 19.12l-1.41 1.41M12 20v2"/></svg>
          </button>
        </div>
      </div>

      {hasVim && <div ref={vimStatusRef} className="h-5 shrink-0 px-3 font-mono text-[12px] text-aeres-muted" />}

      {/* Editor Area */}
      <div className="min-h-0 flex-1">
          <Editor
            height="100%"
            path={activeTab.path}
            language={activeTab.language}
            defaultValue={activeTab.content || ''}
            theme={theme?.includes('light') || theme === 'cutie-paper' ? 'vs' : 'vs-dark'}
            onChange={handleChange}
            onMount={(editor, monaco) => {
              editorRef.current = editor
              monacoRef.current = monaco
              setEditorInstance(editor)
              setEditorLoaded(true)

              const editorDisposables = []

              // Auto-close HTML/JSX tags
              const tagDisposable = editor.onKeyUp((e) => {
                if (e.keyCode === monaco.KeyCode.RightAngle || e.browserEvent?.key === '>') {
                  const model = editor.getModel()
                  const pos = editor.getPosition()
                  if (!model || !pos) return
                  
                  const textUntilPosition = model.getValueInRange({
                    startLineNumber: pos.lineNumber,
                    startColumn: 1,
                    endLineNumber: pos.lineNumber,
                    endColumn: pos.column
                  })
                  
                  const match = textUntilPosition.match(/<([a-zA-Z][a-zA-Z0-9:\-]*)[^>]*>$/)
                  if (match) {
                    const tag = match[1]
                    const voidElements = ['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']
                    if (!voidElements.includes(tag.toLowerCase())) {
                      const closingTag = `</${tag}>`
                      const textAfter = model.getValueInRange({
                        startLineNumber: pos.lineNumber,
                        startColumn: pos.column,
                        endLineNumber: pos.lineNumber,
                        endColumn: pos.column + closingTag.length + 2
                      })
                      
                      if (!textAfter.startsWith(`</${tag}`)) {
                        editor.executeEdits('auto-close-tag', [{
                          range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column),
                          text: closingTag,
                          forceMoveMarkers: true
                        }])
                        editor.setPosition(pos)
                      }
                    }
                  }
                }
              })
              editorDisposables.push(tagDisposable)

              // Setup Emmet for rapid boilerplate and element creation
              try {
                editorDisposables.push(...[emmetHTML, emmetCSS, emmetJSX].map((emmet) => ({ dispose: emmet(monaco) })))
              } catch (err) {
                console.warn('Failed to initialize Emmet:', err)
              }

              editorDisposables.push(...registerLanguageFeatures(monaco), ...registerMergeConflicts(monaco))

              // Register debounced AI Inline Completion Provider
              let autocompleteTimer = null
              const inlineDisposable = monaco.languages.registerInlineCompletionsProvider({ pattern: '**/*' }, {
                provideInlineCompletions: async (model, position, context, token) => {
                  const e = window.electron
                  if (!e?.rag?.autocomplete || useStore.getState().editorSettings.chatSuggestions === false) return { items: [] }

                  return new Promise((resolve) => {
                    if (autocompleteTimer) clearTimeout(autocompleteTimer)
                    autocompleteTimer = setTimeout(async () => {
                      if (token.isCancellationRequested) {
                        resolve({ items: [] })
                        return
                      }

                      const lineText = model.getLineContent(position.lineNumber)
                      if (!lineText.trim()) {
                        resolve({ items: [] })
                        return
                      }

                      const value = model.getValue()
                      const offset = model.getOffsetAt(position)
                      const prefix = value.substring(Math.max(0, offset - 1500), offset)
                      const suffix = value.substring(offset, Math.min(value.length, offset + 1500))

                      try {
                        const res = await e.rag.autocomplete({
                          prefix,
                          suffix,
                          language: model.getLanguageId(),
                          filePath: model.uri.toString()
                        })

                        if (res?.suggestion && !token.isCancellationRequested) {
                          let suggestionText = res.suggestion

                          // Smart prefix overlap resolution
                          const typedOnLine = lineText.substring(0, position.column - 1)
                          
                          // 1. Exact or case-insensitive prefix match
                          if (suggestionText.toLowerCase().startsWith(typedOnLine.toLowerCase())) {
                            suggestionText = suggestionText.substring(typedOnLine.length)
                          } else {
                            // 2. Overlap resolution (find longest overlapping suffix of typedOnLine and prefix of suggestion)
                            let overlapLength = 0
                            const maxOverlap = Math.min(typedOnLine.length, suggestionText.length)
                            for (let i = 1; i <= maxOverlap; i++) {
                              const suffix = typedOnLine.substring(typedOnLine.length - i)
                              const prefixOfSuggestion = suggestionText.substring(0, i)
                              if (suffix.toLowerCase() === prefixOfSuggestion.toLowerCase()) {
                                overlapLength = i
                              }
                            }
                            if (overlapLength > 0) {
                              suggestionText = suggestionText.substring(overlapLength)
                            }
                          }

                          if (!suggestionText.trim()) {
                            resolve({ items: [] })
                            return
                          }

                          resolve({
                            items: [
                              {
                                insertText: suggestionText,
                                range: new monaco.Range(
                                  position.lineNumber,
                                  position.column,
                                  position.lineNumber,
                                  position.column
                                )
                              }
                            ]
                          })
                          return
                        }
                      } catch (err) {
                        console.error('[Autocomplete] Monaco provider error:', err)
                      }
                      resolve({ items: [] })
                    }, 400)
                  })
                },
                disposeInlineCompletions: () => {}
              })

              // Register Symbol Documentation Hover Provider
              const docMappings = {
                // React Hooks
                'useState': {
                  title: 'React.useState',
                  desc: 'useState is a React Hook that lets you add a state variable to your component.',
                  url: 'https://react.dev/reference/react/useState'
                },
                'useEffect': {
                  title: 'React.useEffect',
                  desc: 'useEffect is a React Hook that lets you synchronize a component with an external system.',
                  url: 'https://react.dev/reference/react/useEffect'
                },
                'useContext': {
                  title: 'React.useContext',
                  desc: 'useContext is a React Hook that lets you read and subscribe to context from your component.',
                  url: 'https://react.dev/reference/react/useContext'
                },
                'useRef': {
                  title: 'React.useRef',
                  desc: 'useRef is a React Hook that lets you reference a value that’s not needed for rendering.',
                  url: 'https://react.dev/reference/react/useRef'
                },
                'useMemo': {
                  title: 'React.useMemo',
                  desc: 'useMemo is a React Hook that lets you cache the result of a calculation between re-renders.',
                  url: 'https://react.dev/reference/react/useMemo'
                },
                'useCallback': {
                  title: 'React.useCallback',
                  desc: 'useCallback is a React Hook that lets you cache a callback definition between re-renders.',
                  url: 'https://react.dev/reference/react/useCallback'
                },

                // DOM Builtins
                'getElementById': {
                  title: 'Document.getElementById',
                  desc: 'The getElementById() method of the Document interface returns an Element object whose id property matches the specified string.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/API/Document/getElementById'
                },
                'querySelector': {
                  title: 'Document.querySelector',
                  desc: 'The querySelector() method of the ParentNode interface returns the first Element within the document that matches the specified group of selectors.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/API/Document/querySelector'
                },
                'querySelectorAll': {
                  title: 'Document.querySelectorAll',
                  desc: 'The querySelectorAll() method of the ParentNode interface returns a static NodeList representing a list of the document\'s elements that match the specified group of selectors.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/API/Document/querySelectorAll'
                },
                'addEventListener': {
                  title: 'EventTarget.addEventListener',
                  desc: 'The addEventListener() method of the EventTarget interface sets up a function that will be called whenever the specified event is delivered to the target.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/API/EventTarget/addEventListener'
                },
                'fetch': {
                  title: 'WindowOrWorkerGlobalScope.fetch',
                  desc: 'The fetch() method of the WindowOrWorkerGlobalScope mixin starts the process of fetching a resource from the network, returning a promise which is fulfilled once the response is available.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/API/fetch'
                },

                // Python builtins
                'len': {
                  title: 'Python Built-in Functions: len()',
                  desc: 'Return the length (the number of items) of an object. The argument may be a sequence (such as a string, bytes, tuple, list, or range) or a collection (such as a dictionary, set, or frozen set).',
                  url: 'https://docs.python.org/3/library/functions.html#len'
                },
                'print': {
                  title: 'Python Built-in Functions: print()',
                  desc: 'Print objects to the text stream file, separated by sep and followed by end. sep, end, file, and flush, if present, must be given as keyword arguments.',
                  url: 'https://docs.python.org/3/library/functions.html#print'
                },
                'range': {
                  title: 'Python Built-in Functions: range()',
                  desc: 'Rather than being a function, range is actually an immutable sequence type, whose occurrence is commonly used for looping a specific number of times in for loops.',
                  url: 'https://docs.python.org/3/library/stdtypes.html#range'
                },
                'zip': {
                  title: 'Python Built-in Functions: zip()',
                  desc: 'Iterate over several iterables in parallel, producing tuples with an item from each.',
                  url: 'https://docs.python.org/3/library/functions.html#zip'
                },
                'enumerate': {
                  title: 'Python Built-in Functions: enumerate()',
                  desc: 'Return an enumerate object. iterable must be a sequence, an iterator, or some other object which supports iteration.',
                  url: 'https://docs.python.org/3/library/functions.html#enumerate'
                }
              }

              const htmlTags = {
                'div': {
                  title: 'HTML Element: <div>',
                  desc: 'The Content Division element is the generic container for flow content. It has no effect on the content or layout until styled in some way using CSS.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/div'
                },
                'span': {
                  title: 'HTML Element: <span>',
                  desc: 'The Content Span element is a generic inline container for phrasing content, which does not inherently represent anything. It can be used to group elements for styling purposes.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/span'
                },
                'a': {
                  title: 'HTML Element: <a>',
                  desc: 'The Anchor element (with its href attribute) creates a hyperlink to web pages, files, email addresses, locations in the same page, or anything else a URL can address.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/a'
                },
                'p': {
                  title: 'HTML Element: <p>',
                  desc: 'The Paragraph element represents a paragraph of text. Paragraphs are usually represented in visual media as blocks of text separated from adjacent blocks by blank lines and/or first-line indentation.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/p'
                },
                'img': {
                  title: 'HTML Element: <img>',
                  desc: 'The Image element embeds an image into the document.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/img'
                },
                'button': {
                  title: 'HTML Element: <button>',
                  desc: 'The Button element represents a clickable button, used to submit forms or anywhere in a document for accessible, standard button functionality.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/button'
                },
                'input': {
                  title: 'HTML Element: <input>',
                  desc: 'The Input element is used to create interactive controls for web-based forms in order to accept data from the user.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input'
                },
                'h1': {
                  title: 'HTML Element: <h1>',
                  desc: 'The HTML Section Heading elements represent six levels of section headings. <h1> is the highest section level and <h6> is the lowest.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/Heading_Elements'
                },
                'h2': {
                  title: 'HTML Element: <h2>',
                  desc: 'The HTML Section Heading elements represent six levels of section headings.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/Heading_Elements'
                },
                'h3': {
                  title: 'HTML Element: <h3>',
                  desc: 'The HTML Section Heading elements represent six levels of section headings.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/Heading_Elements'
                },
                'ul': {
                  title: 'HTML Element: <ul>',
                  desc: 'The Unordered List element represents an unordered list of items, typically rendered as a bulleted list.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/ul'
                },
                'ol': {
                  title: 'HTML Element: <ol>',
                  desc: 'The Ordered List element represents an ordered list of items, typically rendered as a numbered list.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/ol'
                },
                'li': {
                  title: 'HTML Element: <li>',
                  desc: 'The List Item element is used to represent an item in a list (ordered or unordered).',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/li'
                },
                'form': {
                  title: 'HTML Element: <form>',
                  desc: 'The Form element represents a document section containing interactive controls for submitting information.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/form'
                },
                'body': {
                  title: 'HTML Element: <body>',
                  desc: 'The HTML Body element represents the content of an HTML document. There can be only one <body> element in a document.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/body'
                },
                'html': {
                  title: 'HTML Element: <html>',
                  desc: 'The HTML Document element represents the root (top-level element) of an HTML document, so it is also referred to as the root element. All other elements must be descendants of this element.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/html'
                }
              }

              const cssProps = {
                'display': {
                  title: 'CSS Property: display',
                  desc: 'Sets whether an element is treated as a block or inline element and the layout used for its children, such as flow, grid, or flex.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/display'
                },
                'position': {
                  title: 'CSS Property: position',
                  desc: 'Sets how an element is positioned in a document. The top, right, bottom, and left properties determine the final location of positioned elements.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/position'
                },
                'margin': {
                  title: 'CSS Property: margin',
                  desc: 'Sets the margin area on all four sides of an element. It is a shorthand for margin-top, margin-right, margin-bottom, and margin-left.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/margin'
                },
                'padding': {
                  title: 'CSS Property: padding',
                  desc: 'Sets the padding area on all four sides of an element. It is a shorthand for padding-top, padding-right, padding-bottom, and padding-left.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/padding'
                },
                'background': {
                  title: 'CSS Property: background',
                  desc: 'Shorthand property for setting most background properties at once, such as background-color, background-image, background-repeat, background-position, and background-size.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/background'
                },
                'color': {
                  title: 'CSS Property: color',
                  desc: 'Sets the foreground color value of an element\'s text content.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/color'
                },
                'font-size': {
                  title: 'CSS Property: font-size',
                  desc: 'Sets the size of the font. Changing the font size also updates the sizes of font-relative length units, such as em, ex, etc.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/font-size'
                },
                'border': {
                  title: 'CSS Property: border',
                  desc: 'Shorthand property for setting an element\'s border width, style, and color.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/border'
                },
                'flex': {
                  title: 'CSS Property: flex',
                  desc: 'Shorthand property that specifies how a flex item will grow or shrink to fit the space available in its flex container.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/flex'
                },
                'grid': {
                  title: 'CSS Property: grid',
                  desc: 'Shorthand property for setting all of the explicit and implicit grid properties in a single declaration.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/grid'
                },
                'width': {
                  title: 'CSS Property: width',
                  desc: 'Sets the width of an element. By default, the property limits the width of the content area.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/width'
                },
                'height': {
                  title: 'CSS Property: height',
                  desc: 'Sets the height of an element. By default, the property limits the height of the content area.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/height'
                },
                'opacity': {
                  title: 'CSS Property: opacity',
                  desc: 'Sets the opacity of an element. Opacity is the degree to which content behind an element is hidden, and is the opposite of transparency.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/opacity'
                },
                'transition': {
                  title: 'CSS Property: transition',
                  desc: 'Shorthand property for transition-property, transition-duration, transition-timing-function, and transition-delay.',
                  url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/transition'
                }
              }

              const hoverDisposable = monaco.languages.registerHoverProvider({ pattern: '**/*' }, {
                provideHover: (model, position) => {
                  const word = model.getWordAtPosition(position)
                  if (!word) return null

                  const language = model.getLanguageId()
                  const searchWord = word.word.toLowerCase()

                  // 1. Handle HTML tags
                  if (language === 'html' || model.uri.path.endsWith('.html')) {
                    const match = htmlTags[searchWord]
                    if (match) {
                      return {
                        range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
                        contents: [
                          { value: `**${match.title}**` },
                          { value: match.desc },
                          { value: `🌐 [MDN Reference](${match.url})` }
                        ]
                      }
                    } else {
                      // Fallback dynamically for any other tag
                      return {
                        range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
                        contents: [
                          { value: `**HTML Element: <${searchWord}>**` },
                          { value: `Standard HTML element representing tag name \`${word.word}\`.` },
                          { value: `🌐 [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/${searchWord})` }
                        ]
                      }
                    }
                  }

                  // 2. Handle CSS properties
                  if (language === 'css' || model.uri.path.endsWith('.css')) {
                    const match = cssProps[searchWord]
                    if (match) {
                      return {
                        range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
                        contents: [
                          { value: `**${match.title}**` },
                          { value: match.desc },
                          { value: `🌐 [MDN Reference](${match.url})` }
                        ]
                      }
                    } else {
                      // Fallback dynamically for any other property
                      return {
                        range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
                        contents: [
                          { value: `**CSS Property: ${searchWord}**` },
                          { value: `Standard CSS rule or value matching property \`${word.word}\`.` },
                          { value: `🌐 [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/CSS/${searchWord})` }
                        ]
                      }
                    }
                  }

                  // 3. Standard built-in fallback
                  const match = docMappings[word.word]
                  if (!match) return null

                  return {
                    range: new monaco.Range(
                      position.lineNumber,
                      word.startColumn,
                      position.lineNumber,
                      word.endColumn
                    ),
                    contents: [
                      { value: `**${match.title}**` },
                      { value: match.desc },
                      { value: `🌐 [Official Documentation Reference](${match.url})` }
                    ]
                  }
                }
              })
              
              editorDisposables.push(inlineDisposable, hoverDisposable)
              
              editor.onDidDispose(() => {
                editorDisposables.forEach(d => d.dispose())
                if (autocompleteTimer) clearTimeout(autocompleteTimer)
                // Closing the last tab removes the editor. Mark it as gone, so the next editor
                // gets the Aeres theme, markers and the other set-up again (UI-30)
                if (editorRef.current === editor) {
                  editorRef.current = null
                  setEditorInstance(null)
                  setEditorLoaded(false)
                }
              })

              // Disable both semantic and syntax validation from Monaco's built-in TypeScript worker.
              // Real diagnostics are provided by the actual LSP server running in the main process.
              // Monaco's built-in checker produces false positives on comments, incomplete code, and non-standard patterns.
              if (monaco.languages.typescript) {
                monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
                  jsx: 1, // 1 = JsxEmit.Preserve (highly standard for Monaco TSX syntax checks)
                  allowNonTsExtensions: true,
                  target: monaco.languages.typescript.ScriptTarget.Latest,
                })
                
                monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
                  noSemanticValidation: true, // Disable semantic checking (to avoid false positive import errors)
                  noSyntaxValidation: false,  // Enable syntax checking (catches basic syntax errors immediately)
                })
                monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
                  noSemanticValidation: true, 
                  noSyntaxValidation: false,
                })
              }

              // Listen for cursor position changes
              editor.onDidChangeCursorPosition((e) => {
                const pos = e.position
                useStore.setState({ cursorLine: pos.lineNumber, cursorColumn: pos.column })
              })

              // Intercept context menu to show custom brutalist Y2K popup
              editor.onContextMenu((e) => {
                e.event.preventDefault()
                e.event.stopPropagation()
                setContextMenu({
                  visible: true,
                  x: e.event.posx,
                  y: e.event.posy
                })
              })

              // Listen for selection changes
              editor.onDidChangeCursorSelection((e) => {
                const selection = e.selection
                if (selection && !selection.isEmpty()) {
                  const model = editor.getModel()
                  if (model) {
                    const text = model.getValueInRange(selection)
                    const charCount = text.length
                    const lineCount = selection.endLineNumber - selection.startLineNumber + 1
                    useStore.setState({ 
                      selectedCount: charCount,
                      selectedLinesCount: lineCount > 1 ? lineCount : 0
                    })
                  }
                } else {
                  useStore.setState({ selectedCount: 0, selectedLinesCount: 0 })
                }
              })

              // Keyboard triggers bubble-up triggers from Monaco Editor
              editor.addAction({
                id: 'aeres.causalBlame',
                label: 'Aeres: Trace cause chain',
                contextMenuGroupId: 'aeres',
                contextMenuOrder: 3,
                run: async (ed) => {
                  const pos = ed.getPosition()
                  const word = ed.getModel().getWordAtPosition(pos)
                  if (!word) return
                  const rootPath = useStore.getState().rootPath
                  useStore.setState({ activeRightTab: 'causemap' })
                  useStore.setState({
                    causalTarget: {
                      filePath: useStore.getState().tabs.find((t) => t.id === useStore.getState().activeTabId)?.path,
                      functionName: word.word,
                      repoPath: rootPath,
                    },
                  })
                },
              })

              editor.addAction({
                id: 'aeres.openLiveServer',
                label: 'Open with Live Server',
                contextMenuGroupId: 'aeres',
                contextMenuOrder: 1,
                run: () => document.dispatchEvent(new CustomEvent('aeres:open-live-server')),
              })
              // --- URL Hover Link Opener ---
              editorDisposables.push(monaco.languages.registerHoverProvider('*', {
                provideHover: (model, position) => {
                  const lineContent = model.getLineContent(position.lineNumber)
                  const urlRegex = /(https?:\/\/[^\s"'`()<>]+)/g
                  let match
                  while ((match = urlRegex.exec(lineContent)) !== null) {
                    const startColumn = match.index + 1
                    const endColumn = startColumn + match[0].length
                    if (position.column >= startColumn && position.column <= endColumn) {
                      return {
                        range: new monaco.Range(position.lineNumber, startColumn, position.lineNumber, endColumn),
                        contents: [
                          { value: `**Follow Link**` },
                          { value: `🌐 [${match[0]}](${match[0]})` },
                          { value: `*(Click link to open in browser)*` }
                        ]
                      }
                    }
                  }
                  return null
                }
              }))

              // --- LSP Providers ---
              const getLspLanguage = (lang) => {
                if (lang === 'javascriptreact') return 'javascript'
                if (lang === 'typescriptreact') return 'typescript'
                return lang
              }
              // --- VS Code Boilerplate Snippets ---
              const snippets = {
                'javascript': [
                  { label: 'clg', detail: 'console.log', insertText: 'console.log($1)' }
                ],
                'typescript': [
                  { label: 'clg', detail: 'console.log', insertText: 'console.log($1)' }
                ],
                'javascriptreact': [
                  { label: 'rfce', detail: 'React Functional Component', insertText: 'import React from "react"\n\nexport default function ${1:ComponentName}() {\n  return (\n    <div>\n      $2\n    </div>\n  )\n}' },
                  { label: 'usee', detail: 'useEffect', insertText: 'useEffect(() => {\n  $1\n  return () => {\n    $2\n  }\n}, [$3])' },
                  { label: 'uses', detail: 'useState', insertText: 'const [${1:state}, set${1/(.*)/${1:/capitalize}/}] = useState(${2:initialState})' },
                  { label: 'clg', detail: 'console.log', insertText: 'console.log($1)' }
                ],
                'typescriptreact': [
                  { label: 'rfce', detail: 'React Functional Component', insertText: 'import React from "react"\n\nexport default function ${1:ComponentName}() {\n  return (\n    <div>\n      $2\n    </div>\n  )\n}' },
                  { label: 'usee', detail: 'useEffect', insertText: 'useEffect(() => {\n  $1\n  return () => {\n    $2\n  }\n}, [$3])' },
                  { label: 'uses', detail: 'useState', insertText: 'const [${1:state}, set${1/(.*)/${1:/capitalize}/}] = useState(${2:initialState})' },
                  { label: 'clg', detail: 'console.log', insertText: 'console.log($1)' }
                ],
                'html': [
                  { label: '!', detail: 'HTML Boilerplate', insertText: '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>${1:Document}</title>\n</head>\n<body>\n  $2\n</body>\n</html>' }
                ],
                'python': [
                  { label: 'for', detail: 'For Loop', insertText: 'for ${1:item} in ${2:iterable}:\n    $3' },
                  { label: 'def', detail: 'Function Definition', insertText: 'def ${1:function_name}($2):\n    $3' },
                  { label: 'class', detail: 'Class Definition', insertText: 'class ${1:ClassName}:\n    def __init__(self, $2):\n        $3' },
                  { label: 'ifm', detail: 'if __name__ == "__main__"', insertText: 'if __name__ == "__main__":\n    ${1:main()}' }
                ]
              }
              
              for (const [language, mySnippets] of Object.entries(snippets)) {
                editorDisposables.push(monaco.languages.registerCompletionItemProvider(language, {
                  provideCompletionItems: (model, position) => {
                    const word = model.getWordUntilPosition(position)
                    const range = {
                      startLineNumber: position.lineNumber,
                      endLineNumber: position.lineNumber,
                      startColumn: word.startColumn,
                      endColumn: word.endColumn
                    }
                    return {
                      suggestions: mySnippets.map(s => ({
                        label: s.label,
                        kind: monaco.languages.CompletionItemKind.Snippet,
                        documentation: s.detail,
                        insertText: s.insertText,
                        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                        range
                      }))
                    }
                  }
                }))
              }

              // --- Breakpoint Management ---
              editor.onMouseDown((e) => {
                if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
                    e.target.type === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS) {
                  const line = e.target.position.lineNumber
                  const { tabs, activeTabId: openId, toggleBreakpoint } = useStore.getState()
                  const path = tabs.find((t) => t.id === openId)?.path
                  if (path) toggleBreakpoint(path, line)
                }
              })
            }}
            options={{
              fontFamily: opt('fontFamily'),
              fontSize: opt('fontSize'),
              lineHeight: opt('lineHeight'),
              fontLigatures: opt('fontLigatures'),
              tabSize: opt('tabSize'),
              insertSpaces: opt('useSpaces'),
              detectIndentation: false,
              wordWrap: opt('wordWrap'),
              wordWrapColumn: opt('wordWrapColumn'),
              rulers: opt('ruler') > 0 ? [opt('ruler')] : [],
              lineNumbers: opt('lineNumbers'),
              minimap: { enabled: opt('minimap') },
              renderWhitespace: opt('renderWhitespace'),
              automaticLayout: true,
              // Not loaded from disk yet: typing now would replace the real file
              readOnly: activeTab.content === undefined,
              contextmenu: false,
              fixedOverflowWidgets: true,
              formatOnType: opt('formatOnType'),
              formatOnPaste: opt('formatOnPaste'),
              wordBasedSuggestions: 'allDocuments',
              quickSuggestions: opt('quickSuggestions'),
              suggestOnTriggerCharacters: opt('quickSuggestions'),
              suggest: {
                showWords: true,
                snippetsPreventQuickSuggestions: false,
              },
              bracketPairColorization: { enabled: opt('bracketPairColorization') },
              autoClosingBrackets: opt('autoClosingBrackets'),
              autoClosingQuotes: opt('autoClosingBrackets'),
              renderLineHighlight: opt('renderLineHighlight'),
              guides: { bracketPairs: opt('indentGuides'), indentation: opt('indentGuides') },
              cursorStyle: opt('cursorStyle'),
              cursorBlinking: reduceMotion && opt('cursorBlinking') !== 'solid' ? 'blink' : opt('cursorBlinking'),
              cursorSmoothCaretAnimation: opt('smoothCaret') && !reduceMotion ? 'on' : 'off',
              smoothScrolling: opt('smoothScrolling') && !reduceMotion,
              stickyScroll: { enabled: opt('stickyScroll') },
              scrollBeyondLastLine: opt('scrollBeyondLastLine'),
              folding: opt('folding'),
              glyphMargin: true, // where breakpoint dots are drawn
              links: true,
              mouseWheelZoom: opt('mouseWheelZoom'),
              acceptSuggestionOnCommitCharacter: true,
              acceptSuggestionOnEnter: 'smart',
              snippetSuggestions: 'inline',
              inlineSuggest: { enabled: true },
              matchBrackets: 'always',
              showUnused: true,
              showDeprecated: true
            }}
          />
        </div>

      {/* Custom Y2K Neo-Brutalist Context Menu */}
      {contextMenu.visible && createPortal(
        <div 
          className="fixed z-[9999] w-64 rounded-2xl border-2 border-black bg-[#13141f] text-white p-1.5 shadow-[2px_2px_0px_#000] select-none font-sans max-h-[80vh] overflow-y-auto scrollbar-hide"
          style={{ 
            left: `${Math.min(contextMenu.x, window.innerWidth - 270)}px`, 
            top: `${Math.min(contextMenu.y, Math.max(0, window.innerHeight - 550))}px` 
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Live Server for HTML */}
          {isHTML && (
            <>
              <button onClick={() => { handleOpenLiveServer(); setContextMenu({ visible: false }) }}
                className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-violet-400 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all font-bold border border-dashed border-violet-500/30 hover:border-solid hover:border-black mb-1.5"
              >
                <span className="flex items-center gap-1.5">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                  Open with Live Server
                </span>
                <span className="text-[12px] opacity-65 font-mono">Alt+L</span>
              </button>
              <div className="h-[1px] bg-black/25 my-1" />
            </>
          )}

          {/* Group 1: Navigation */}
          <button onClick={() => { triggerMonacoAction('aeres.causalBlame'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-amber-400 hover:bg-amber-400 hover:text-black hover:font-bold rounded-xl transition-all border border-dashed border-amber-400/30 hover:border-solid hover:border-black mb-1.5"
          >
            <span>Trace cause chain (Git Blame)</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.revealDefinition'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Go to Definition</span>
            <span className="text-[12px] opacity-65 font-mono">F12</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.goToTypeDefinition'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Go to Type Definition</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.goToDeclaration'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Go to Source Definition</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.goToImplementation'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Go to Implementations</span>
            <span className="text-[12px] opacity-65 font-mono">Ctrl+F12</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.goToReferences'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Go to References</span>
            <span className="text-[12px] opacity-65 font-mono">Shift+F12</span>
          </button>

          {/* Peek Submenu */}
          <div>
            <button 
              onClick={() => setActivePeekSubmenu(!activePeekSubmenu)}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 text-xs rounded-xl transition-all ${activePeekSubmenu ? 'bg-aeres-violet/20 text-violet-400 font-bold' : 'text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold'}`}
            >
              <span>Peek</span>
              <span className={`text-[12px] opacity-65 transition-transform ${activePeekSubmenu ? 'rotate-90' : ''}`}>▸</span>
            </button>
            {activePeekSubmenu && (
              <div className="pl-3 pr-1 py-1 flex flex-col gap-1 border-l-2 border-violet-500/20 ml-3.5 my-1 bg-black/10 rounded-r-xl animate-in slide-in-from-top-1 duration-100">
                <button onClick={() => { triggerMonacoAction('editor.action.peekDefinition'); setContextMenu({ visible: false }) }}
                  className="w-full text-left px-2 py-1.5 text-[12px] text-slate-300 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-lg transition-all"
                >
                  Peek Definition
                </button>
                <button onClick={() => { triggerMonacoAction('editor.action.peekReferences'); setContextMenu({ visible: false }) }}
                  className="w-full text-left px-2 py-1.5 text-[12px] text-slate-300 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-lg transition-all"
                >
                  Peek References
                </button>
              </div>
            )}
          </div>

          <div className="h-[1px] bg-black/25 my-1" />

          {/* Group 2: Find References */}
          <button onClick={() => { triggerMonacoAction('editor.action.referenceSearch.trigger'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Find All References</span>
            <span className="text-[12px] opacity-65 font-mono">Shift+Alt+F12</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.goToImplementation'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Find All Implementations</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.showCallHierarchy'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Show Call Hierarchy</span>
            <span className="text-[12px] opacity-65 font-mono">Shift+Alt+H</span>
          </button>

          <div className="h-[1px] bg-black/25 my-1" />

          {/* Group 3: Chat Integration */}
          <button onClick={() => { handleAddFileToChat(); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Add File to Chat</span>
          </button>
          
          <button onClick={() => { handleOpenInlineChat(); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Open Chat</span>
          </button>
          
          <button onClick={() => { handleExplain(); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Explain</span>
          </button>
          
          <button onClick={() => { handleReview(); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Review</span>
          </button>

          <div className="h-[1px] bg-black/25 my-1" />

          {/* Group 4: Code Modification */}
          <button onClick={() => { triggerMonacoAction('editor.action.rename'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Rename Symbol</span>
            <span className="text-[12px] opacity-65 font-mono">F2</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.changeAll'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Change All Occurrences</span>
            <span className="text-[12px] opacity-65 font-mono">Ctrl+F2</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.formatDocument'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Format Document</span>
            <span className="text-[12px] opacity-65 font-mono">Shift+Alt+F</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.refactor'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Refactor...</span>
            <span className="text-[12px] opacity-65 font-mono">Ctrl+Shift+R</span>
          </button>
          
          <button onClick={() => { triggerMonacoAction('editor.action.sourceAction'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Source Action...</span>
            <span className="text-[12px] opacity-65 font-mono">Alt+Insert</span>
          </button>

          <div className="h-[1px] bg-black/25 my-1" />

          {/* Group 5: Clipboard */}
          <button onClick={() => { handleCut(); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Cut</span>
            <span className="text-[12px] opacity-65 font-mono">Ctrl+X</span>
          </button>
          
          <button onClick={() => { handleCopy(); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Copy</span>
            <span className="text-[12px] opacity-65 font-mono">Ctrl+C</span>
          </button>
          
          <button onClick={() => { handlePaste(); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Paste</span>
            <span className="text-[12px] opacity-65 font-mono">Ctrl+V</span>
          </button>

          <div className="h-[1px] bg-black/25 my-1" />

          {/* Group 6: System */}
          <button onClick={() => { triggerMonacoAction('editor.action.quickCommand'); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-slate-200 hover:bg-aeres-violet hover:text-black hover:font-bold rounded-xl transition-all"
          >
            <span>Command Palette...</span>
            <span className="text-[12px] opacity-65 font-mono">Ctrl+Shift+P</span>
          </button>

          <div className="h-[1px] bg-black/25 my-1" />

          {/* CodeSnap */}
          <button onClick={() => { handleCodeSnap(); setContextMenu({ visible: false }) }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-aeres-violet hover:bg-aeres-violet hover:text-black hover:font-black rounded-xl transition-all border border-dashed border-aeres-violet/40 hover:border-solid hover:border-black"
          >
            <span className="flex items-center gap-1.5">CodeSnap <Camera size={14} /></span>
          </button>
        </div>,
        document.body
      )}

      {/* CodeSnap Modal */}
      {codeSnapData.visible && (
        <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-black/70 backdrop-blur-md p-6">
          <div className="relative max-w-2xl w-full bg-[#13141f] border-2 border-black rounded-3xl overflow-hidden shadow-[2px_2px_0px_#000] p-6 animate-scale-up">
            <h3 className="text-sm font-extrabold text-aeres-violet mb-4 flex items-center gap-2">
              <Camera size={18} /> Aeres CodeSnap
            </h3>
            
            {/* The Snap Card with Vibrant Gradient Backdrop */}
            <div id="codesnap-card" className="relative p-6 rounded-2xl bg-gradient-to-tr from-violet-600 via-indigo-600 to-pink-500 shadow-2xl flex flex-col min-h-[220px]">
              {/* Frosted Code Shell */}
              <div className="rounded-xl bg-slate-950/85 border border-white/10 p-4 shadow-xl backdrop-blur-md flex-1">
                {/* Header window control dots */}
                <div className="flex items-center gap-1.5 mb-3">
                  <div className="w-2.5 h-2.5 rounded-full bg-[#ff5f56]" />
                  <div className="w-2.5 h-2.5 rounded-full bg-[#ffbd2e]" />
                  <div className="w-2.5 h-2.5 rounded-full bg-[#27c93f]" />
                  <span className="text-[12px] text-slate-400 font-mono ml-2">{codeSnapData.fileName}</span>
                </div>
                {/* Code Body */}
                <pre className="text-xs text-white leading-relaxed font-mono whitespace-pre overflow-x-auto max-h-72 p-1">
                  {codeSnapData.code}
                </pre>
              </div>
            </div>
            
            {/* Controls */}
            <div className="flex gap-3 justify-end mt-5">
              <button
                onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(codeSnapData.code); const store = useStore.getState(); store.showToast('Code copied to the clipboard'); }}
                className="px-4 py-1.5 bg-aeres-violet text-black text-xs font-black rounded-full border-2 border-black shadow-[2px_2px_0px_#000] active:translate-x-[1px] active:translate-y-[1px] active:shadow-[1px_1px_0px_#000] hover:scale-105 transition cursor-pointer"
              >
                <div className="flex items-center gap-1.5 justify-center"><Clipboard size={14} /> Copy Code</div>
              </button>
              <button
                onClick={() => setCodeSnapData({ visible: false, code: '', fileName: '' })}
                className="px-4 py-1.5 bg-red-500 text-black text-xs font-black rounded-full border-2 border-black shadow-[2px_2px_0px_#000] active:translate-x-[1px] active:translate-y-[1px] active:shadow-[1px_1px_0px_#000] hover:scale-105 transition cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
