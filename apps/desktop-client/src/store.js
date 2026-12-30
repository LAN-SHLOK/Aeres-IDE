import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { detectLanguage } from './utils/langDetect.js'
import { baseName, isAbsolutePath, isDatabaseFile, pathKey, samePath, sameText } from './utils/paths.js'
import { isTrusted } from './utils/trust.js'

let _tabIdCounter = 0
let _jumpCounter = 0

// Sidebar views that take the whole width, so the chat panel is not shown next to them
export const FULL_WIDTH_VIEWS = ['radar', 'sunburst', 'preview', 'api']
// Views shown in place of the editor. Opening a file leaves them, or the file stays hidden (UI-28)
export const EDITOR_COVERING_VIEWS = ['radar', 'perf', 'arch', 'sunburst', 'preview', 'api']

/** The part of the state that makes the editor visible again */
const showEditor = (s) => ({
  ...(EDITOR_COVERING_VIEWS.includes(s.activeSidebarTab) ? { activeSidebarTab: 'files' } : {}),
  ...(s.activeRightTab === 'causemap' ? { activeRightTab: 'chat' } : {}),
})

export const useStore = create(
  persist(
    (set, get) => ({
      // AUTH
      authStatus: { authenticated: false, email: null },
      setAuthStatus: (s) => set({ authStatus: s }),

      // BACKEND
      backendUrl: null,
      backendError: null,
      setBackendUrl: (url) => set({ backendUrl: url, backendError: null }),
      setBackendError: (err) => set({ backendError: err }),

      // WORKSPACE
      rootPath: null,
      fileTree: null,
      comparePath: null,
      fileClipboard: null, // { path, name, cut } from the Explorer menu
      explorerOpenPaths: [], // array of paths to keep expanded
      setRootPath: (p) => set({ rootPath: p }),
      // Another folder is opened: nothing of the old project may stay (UI-31)
      resetProjectState: (root) => set({
        rootPath: root, fileTree: null, comparePath: null, fileClipboard: null, explorerOpenPaths: [],
        tabs: [], activeTabId: null, recentlyClosedTabs: [], batchModernizeState: null,
        terminals: [], activeTerminalId: null,
        diagnostics: {}, healthScore: null, healthIssues: [], healthCoverage: null,
        gitStatus: { branch: '', files: [], ahead: 0, behind: 0 }, gitTask: null, gitRequest: null, causalTarget: null,
        breakpoints: {}, callStack: [], variables: { locals: [], watch: [] }, debugSession: null, debugState: 'idle',
        chatMessages: [], agentMessages: [], agentSteps: [], agentChanges: [], pendingConfirm: null,
        chatRequests: [], chatAbort: null, agentRunning: false,
        availableEnvironments: [], activeEnvironment: null, currentSessionName: 'No Session',
      }),
      setFileTree: (t) => set({ fileTree: t }),
      setComparePath: (p) => set({ comparePath: p }),
      toggleExplorerOpenPath: (path, forceOpen) => set((s) => {
        const next = new Set(s.explorerOpenPaths)
        if (forceOpen) { next.add(path) } else if (next.has(path)) { next.delete(path) } else { next.add(path) }
        return { explorerOpenPaths: Array.from(next) }
      }),

      // OVERLAYS
      quickOpenOpen: false,
      setQuickOpenOpen: (open) => set({ quickOpenOpen: open }),
      paletteOpen: false,
      setPaletteOpen: (open) => set({ paletteOpen: open }),
      keybindingsOpen: false,
      toast: null, // { text, type: 'info' | 'error' }
      showToast: (text, type = 'info') => set({ toast: { text, type } }),
      gitRequest: null, // 'push' | 'pull' | 'fetch', carried out by the Git panel
      setKeybindingsOpen: (open) => set({ keybindingsOpen: open }),

      // TABS
      tabs: [],
      activeTabId: null,
      recentlyClosedTabs: [],
      cursorLine: 1,
      cursorColumn: 1,
      selectedCount: 0,
      selectedLinesCount: 0,

      openTab: (file) => {
        const state = get()
        // A place to show once: Go to Definition, a search result, a breakpoint. A new number
        // every time, so the same line can be shown twice. Without one, the editor keeps
        // where you were in that file (UI-27, UI-30).
        const jump = file.line ? { line: file.line, column: file.column || 1, at: ++_jumpCounter } : undefined
        const existing = state.tabs.find((t) => samePath(t.path, file.path))
        if (existing) {
          const updatedTabs = state.tabs.map(t =>
            t.id === existing.id ? { ...t, ...(jump ? { jump } : {}), highlightLines: file.highlightLines } : t
          )
          set({ tabs: updatedTabs, activeTabId: existing.id, ...showEditor(state) })
          return existing.id
        }
        const id = `tab_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`
        const name = file.name || baseName(file.path)
        const { line: _line, column: _column, ...rest } = file
        const tab = {
          ...rest, id, name, language: file.language || detectLanguage(name),
          savedContent: file.content, isDirty: false, isPinned: false, jump,
        }
        set({ tabs: [...state.tabs, tab], activeTabId: id, ...showEditor(state) })
        if (file.content === undefined) get().loadTabContent(id)
        return id
      },

      // Tabs opened without text (from a panel or a session) must show the real file, never a blank one
      loadTabContent: async (id) => {
        const tab = get().tabs.find((t) => t.id === id)
        if (!tab || !isAbsolutePath(tab.path) || isDatabaseFile(tab.path) || !window.electron?.fs) return
        try {
          const content = await window.electron.fs.readFile(tab.path)
          if (get().tabs.find((t) => t.id === id)?.content === undefined) {
            get().updateTab(id, { content, savedContent: content, isDirty: false })
          }
        } catch (err) {
          get().closeTab(id)
          get().appendOutputLog('error', `Could not open ${tab.path}: ${err?.message || err}`)
          get().showOutputPanel()
        }
      },

      updateTab: (id, patch) =>
        set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),

      setActiveTab: (id) => set((s) => ({ activeTabId: id, ...showEditor(s) })),

      closeTab: (id) => {
        const state = get()
        const tab = state.tabs.find((t) => t.id === id)
        const remaining = state.tabs.filter((t) => t.id !== id)
        const closed = tab
          ? [tab, ...state.recentlyClosedTabs].slice(0, 10)
          : state.recentlyClosedTabs
        let nextActive = state.activeTabId
        if (state.activeTabId === id) {
          nextActive = remaining.length > 0 ? remaining[remaining.length - 1].id : null
        }
        set({ tabs: remaining, activeTabId: nextActive, recentlyClosedTabs: closed })
      },

      closeAllTabs: () => {
        const state = get()
        const pinned = state.tabs.filter((t) => t.isPinned)
        const unpinned = state.tabs.filter((t) => !t.isPinned)
        const closed = [...unpinned, ...state.recentlyClosedTabs].slice(0, 10)
        set({ tabs: pinned, activeTabId: pinned.length > 0 ? pinned[0].id : null, recentlyClosedTabs: closed })
      },

      closeOtherTabs: () => {
        const state = get()
        const active = state.tabs.find(t => t.id === state.activeTabId)
        if (active) {
          const keepTabs = state.tabs.filter((t) => t.isPinned || t.id === active.id)
          const toClose = state.tabs.filter((t) => !t.isPinned && t.id !== active.id)
          const closed = [...toClose, ...state.recentlyClosedTabs].slice(0, 10)
          set({ tabs: keepTabs, recentlyClosedTabs: closed })
        }
      },

      setTabDirty: (id, dirty) =>
        set((s) => ({
          tabs: s.tabs.map((t) => (t.id === id ? { ...t, isDirty: dirty } : t)),
        })),

      setTabContent: (id, content) =>
        set((s) => ({
          // Undoing back to the saved text also clears the unsaved mark
          tabs: s.tabs.map((t) => (t.id === id ? { ...t, content, isDirty: !sameText(content, t.savedContent) } : t)),
        })),

      pinTab: (id) =>
        set((s) => ({
          tabs: s.tabs.map((t) => (t.id === id ? { ...t, isPinned: !t.isPinned } : t)),
        })),

      reopenLastTab: () => {
        const state = get()
        if (state.recentlyClosedTabs.length === 0) return
        const [tab, ...rest] = state.recentlyClosedTabs
        set({ recentlyClosedTabs: rest })
        const { path, name, language, virtual } = tab
        // Read files again from disk; only tabs without a file keep their old text
        const onDisk = isAbsolutePath(path) && !virtual
        state.openTab({ path, name, language, virtual, ...(onDisk ? {} : { content: tab.content }) })
      },

      // EDITOR
      editorSettings: {
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 14,
        lineHeight: 1.6,
        tabSize: 2,
        useSpaces: true,
        wordWrap: 'off',
        minimap: true,
      },
      // { provider, options: { [provider]: { url, model, fastModel } } }. Keys are in the system password store.
      setAi: (ai) => {
        window.electron?.ai?.choose(ai)
        get().setEditorSetting('ai', ai)
      },
      setEditorSetting: (key, val) => {
        set((s) => ({
          editorSettings: { ...s.editorSettings, [key]: val },
        }))
      },
      // Present mode, for projectors: light theme, bigger code and interface. A second call puts
      // the earlier settings back. Projectors cannot show black, so dark themes lose contrast there.
      presentMode: null, // the settings before Present mode, or null
      togglePresentMode: () => {
        const s = get()
        if (s.presentMode) {
          const before = s.presentMode
          set({ presentMode: null, theme: before.theme, editorSettings: { ...s.editorSettings, fontSize: before.fontSize, zoomLevel: before.zoomLevel, minimap: before.minimap } })
          return
        }
        const before = { theme: s.theme, fontSize: s.editorSettings.fontSize, zoomLevel: s.editorSettings.zoomLevel || 0, minimap: s.editorSettings.minimap }
        set({ presentMode: before, theme: 'cutie-paper', editorSettings: { ...s.editorSettings, fontSize: 20, zoomLevel: Math.max(before.zoomLevel, 1), minimap: false } })
      },

      // MODERNIZE
      batchModernizeState: null, // { depName, files: [{ path, originalCode, fixedCode, status: 'pending'|'modernizing'|'review'|'accepted'|'rejected'|'error'|'unchanged' }], currentIndex: 0 }
      
      setBatchModernizeState: (state) => set({ batchModernizeState: state }),
      setBatchModernizeFileStatus: (index, status, data = {}) => set((s) => {
        if (!s.batchModernizeState) return s
        const files = [...s.batchModernizeState.files]
        if (files[index]) {
          files[index] = { ...files[index], status, ...data }
        }
        return { batchModernizeState: { ...s.batchModernizeState, files } }
      }),
      cancelBatchModernize: () => set({ batchModernizeState: null, modernizeState: 'idle' }),

      // TERMINAL
      terminals: [],
      terminalPanelOpen: false,
      terminalPanelHeight: 250,
      activeTerminalId: null,

      addTerminal: (term) =>
        set((s) => ({
          terminals: [...s.terminals, term],
          activeTerminalId: term.id,
          terminalPanelOpen: true,
        })),

      removeTerminal: (id) =>
        set((s) => {
          const remaining = s.terminals.filter((t) => t.id !== id)
          return {
            terminals: remaining,
            activeTerminalId:
              s.activeTerminalId === id
                ? remaining.length > 0
                  ? remaining[remaining.length - 1].id
                  : null
                : s.activeTerminalId,
          }
        }),

      setTerminalPanelOpen: (open) => set({ terminalPanelOpen: open }),
      setTerminalPanelHeight: (h) => set({ terminalPanelHeight: h }),
      setActiveTerminalId: (id) => set({ activeTerminalId: id }),
      
      outputLog: [],
      appendOutputLog: (type, msg) => set((s) => ({
        outputLog: [...s.outputLog, { id: Date.now() + Math.random(), type, msg, time: new Date().toLocaleTimeString() }].slice(-500),
        // Zen mode hides the Output panel: show errors as a message instead, so a failed save is seen (UI-35)
        ...(type === 'error' && s.zenMode ? { toast: { text: String(msg), type: 'error' } } : {}),
      })),
      clearOutputLog: () => set({ outputLog: [] }),

      // DEBUGGER
      debugSession: null,
      debugState: 'idle', // idle | running | paused | stopped
      breakpoints: {},
      callStack: [],
      variables: { locals: [], watch: [] },

      setDebugSession: (s) => set({ debugSession: s }),
      setDebugState: (st) => set({ debugState: st }),
      toggleBreakpoint: (filePath, line) =>
        set((s) => {
          const bps = { ...s.breakpoints }
          const fileBps = bps[filePath] || []
          const existing = fileBps.findIndex((b) => b.line === line)
          if (existing >= 0) {
            bps[filePath] = fileBps.filter((_, i) => i !== existing)
          } else {
            bps[filePath] = [...fileBps, { line, condition: '', enabled: true }]
          }
          return { breakpoints: bps }
        }),
      setCallStack: (cs) => set({ callStack: cs }),
      setVariables: (v) => set({ variables: v }),

      // GIT
      gitStatus: { branch: '', files: [], ahead: 0, behind: 0 }, // filled in for the open folder
      gitTask: null,
      gitPanelOpen: false,
      gitPanelTab: 'changes', // changes | history | branches
      setGitStatus: (gs) => set({ gitStatus: gs }),
      setGitTask: (task) => set({ gitTask: task }),
      setGitPanelOpen: (open) => set({ gitPanelOpen: open }),
      setGitPanelTab: (tab) => set({ gitPanelTab: tab }),
      showBlame: false,
      setShowBlame: (val) => set({ showBlame: val }),
      showTemporal: true,
      setShowTemporal: (val) => set({ showTemporal: val }),

      // CAUSAL MAP
      causalTarget: null,
      setCausalTarget: (target) => set((s) => ({ 
        causalTarget: target,
        rightPanelOpen: !!target,
        activeRightTab: target ? 'causemap' : s.activeRightTab
      })),

      // DIAGNOSTICS
      diagnostics: {},
      setDiagnostics: (filePath, markers) =>
        set((s) => ({
          diagnostics: { ...s.diagnostics, [filePath]: markers },
        })),
      lspStatus: {},
      setLspStatus: (lang, status) =>
        set((s) => ({
          lspStatus: { ...s.lspStatus, [lang]: status },
        })),

      // HEALTH DASHBOARD
      healthScore: null,
      healthIssues: [],
      isScanningHealth: false,
      setHealthData: (score, issues, coverage = null) => set({ healthScore: score, healthIssues: issues, healthCoverage: coverage }),
      healthCoverage: null, // { read, total } files
      setIsScanningHealth: (scanning) => set({ isScanningHealth: scanning }),

      // LAYOUT
      sidebarWidth: 260,
      rightPanelOpen: true,
      rightPanelWidth: 380,
      activeSidebarTab: 'files', // files | search | git | debug
      activeRightTab: 'chat', // chat | problems
      theme: 'cutie-dark',
      fileIconTheme: 'material-icons',
      productIconTheme: 'default',
      installedExtensions: [], // Fetched dynamically now
      disabledExtensions: [],

      setSidebarWidth: (w) => set({ sidebarWidth: w }),
      setRightPanelWidth: (w) => set({ rightPanelWidth: w }),
      // Avatar per signed-in profile (email), saved on this computer
      profileAvatars: {},
      setProfileAvatar: (email, id) => set((s) => ({ profileAvatars: { ...s.profileAvatars, [email || 'local']: id } })),
      setActiveSidebarTab: (tab) => {
        // "Output" lives in the bottom panel, not in the sidebar
        if (tab === 'output') get().showOutputPanel()
        else set({ activeSidebarTab: tab })
      },
      showOutputPanel: () => {
        set({ terminalPanelOpen: true })
        // Wait for the panel to mount before selecting its tab
        setTimeout(() => window.dispatchEvent(new CustomEvent('aeres:select-terminal-tab', { detail: 'output' })), 50)
      },
      setActiveRightTab: (tab) => set({ activeRightTab: tab }),
      toggleRightPanel: () => set((s) => ({ rightPanelOpen: !s.rightPanelOpen })),

      // Catalyst launch request: a flag (not a one-shot event) so it survives
      // the chat panel being closed or still lazy-loading. RagChat consumes it.
      catalystRequested: false,
      requestCatalyst: () => set((s) => ({
        catalystRequested: true,
        rightPanelOpen: true,
        activeRightTab: 'chat',
        // These sidebar tabs take over the right panel area (see App.jsx), so fall back to files
        activeSidebarTab: ['radar', 'sunburst', 'preview', 'api'].includes(s.activeSidebarTab) ? 'files' : s.activeSidebarTab,
      })),
      clearCatalystRequest: () => set({ catalystRequested: false }),

      zenMode: false,
      toggleZenMode: () => set((s) => ({ zenMode: !s.zenMode, rightPanelOpen: s.zenMode, activeSidebarTab: s.zenMode ? 'files' : null })),
      typewriterMode: false,
      toggleTypewriterMode: () => set((s) => ({ typewriterMode: !s.typewriterMode })),

      toggleTheme: () => set((s) => ({ theme: s.theme.includes('light') || s.theme === 'cutie-paper' ? 'cutie-dark' : 'cutie-light' })),
      setTheme: (theme) => set({ theme }),
      setFileIconTheme: (theme) => set({ fileIconTheme: theme }),
      setProductIconTheme: (theme) => set({ productIconTheme: theme }),
      serverUrl: null,
      setServerUrl: (url) => set({ serverUrl: url }),
      // EXTENSIONS: installed ones live in <project>/extensions/, so the lists are per project.
      // installedExtensions and disabledExtensions always describe the open project.
      extensionInfo: {}, // id -> { name, desc, author } from each extension's manifest.json
      disabledExtensionsByProject: {}, // pathKey(project) -> ids turned off there
      disabledExtensionsMigrated: false, // older versions kept one disabled list for all projects
      setInstalledExtensions: (list) => {
        const items = (Array.isArray(list) ? list : []).map((e) => (typeof e === 'string' ? { id: e } : e)).filter((e) => e?.id)
        set((s) => ({
          installedExtensions: items.map((e) => e.id),
          extensionInfo: { ...s.extensionInfo, ...Object.fromEntries(items.filter((e) => e.name).map((e) => [e.id, e])) },
        }))
      },
      setProjectDisabledExtensions: (ids) => set((s) => {
        const key = s.rootPath ? pathKey(s.rootPath) : null
        return {
          disabledExtensions: ids,
          ...(key ? { disabledExtensionsByProject: { ...s.disabledExtensionsByProject, [key]: ids } } : {}),
        }
      }),
      /** Read the open project's extensions from disk. With activate, start the enabled ones,
       *  but only in a folder the user trusts (each extension is still asked about once). */
      refreshExtensions: async ({ activate = false } = {}) => {
        const root = get().rootPath
        if (!root) return set({ installedExtensions: [] })
        const key = pathKey(root)
        if (!get().disabledExtensionsMigrated) {
          // Keep the old list for the first project opened after the update
          const old = Array.isArray(get().disabledExtensions) ? get().disabledExtensions : []
          set((s) => ({
            disabledExtensionsMigrated: true,
            disabledExtensionsByProject: { [key]: old, ...s.disabledExtensionsByProject },
          }))
        }
        set((s) => ({ disabledExtensions: s.disabledExtensionsByProject[key] || [] }))
        if (!window.electron?.extensions) return
        let list
        try {
          list = await window.electron.extensions.installed(root)
        } catch (e) {
          console.warn('[Extensions] Could not read installed extensions:', e)
          return
        }
        if (!get().rootPath || pathKey(get().rootPath) !== key) return // another project was opened meanwhile
        get().setInstalledExtensions(list)
        if (!activate || !isTrusted(root)) return
        const { extensionHost } = await import('./utils/extensionHost.js')
        for (const id of get().installedExtensions) {
          if (pathKey(get().rootPath || '') !== key) return
          if (!get().disabledExtensions.includes(id)) await extensionHost.loadExtension(id, { askOnce: true })
        }
      },
      installExtension: async (id) => {
        const state = get()
        if (state.installedExtensions.includes(id)) return true
        const root = state.rootPath
        if (!root) {
          state.showToast('Open a project folder first: extensions are saved in the project.', 'error')
          return false
        }
        if (!window.electron?.extensions) {
          state.showToast('Extensions work only in the Aeres desktop app.', 'error')
          return false
        }
        try {
          await window.electron.extensions.install(id, root)
        } catch (e) {
          get().showToast(`The extension could not be installed: ${e?.message || e}`, 'error')
          return false
        }
        if (pathKey(get().rootPath || '') !== pathKey(root)) return false
        set((s) => ({ installedExtensions: s.installedExtensions.includes(id) ? s.installedExtensions : [...s.installedExtensions, id] }))
        await get().refreshExtensions()
        const { extensionHost } = await import('./utils/extensionHost.js')
        await extensionHost.loadExtension(id)
        return true
      },
      uninstallExtension: async (id) => {
        const state = get()
        if (window.electron?.extensions && state.rootPath) {
          try {
            await window.electron.extensions.uninstall(id, state.rootPath)
          } catch (e) {
            get().showToast(`The extension could not be removed: ${e?.message || e}`, 'error')
            return false
          }
        }
        set((s) => ({ installedExtensions: s.installedExtensions.filter((x) => x !== id) }))
        get().setProjectDisabledExtensions(get().disabledExtensions.filter((x) => x !== id))
        const { extensionHost } = await import('./utils/extensionHost.js')
        await extensionHost.unloadExtension(id)
        return true
      },
      toggleDisableExtension: async (id) => {
        const isCurrentlyDisabled = get().disabledExtensions.includes(id)
        get().setProjectDisabledExtensions(isCurrentlyDisabled
          ? get().disabledExtensions.filter((x) => x !== id)
          : [...get().disabledExtensions, id])
        const { extensionHost } = await import('./utils/extensionHost.js')
        if (isCurrentlyDisabled) await extensionHost.loadExtension(id)
        else await extensionHost.unloadExtension(id)
      },

      // SESSIONS
      currentSessionName: 'No Session',
      setCurrentSessionName: (name) => set({ currentSessionName: name }),

      saveSession: async (name) => {
        if (!window.electron || !window.electron.sessions) {
          console.warn('[Store] sessions API not available in this environment')
          return { error: 'Sessions not available' }
        }
        const state = get()
        const serializableState = {
          // Only which files were open: their text is read from disk again when restored
          tabs: state.tabs.filter((t) => isAbsolutePath(t.path) && !t.virtual)
            .map(({ id, path, name, language, isPinned }) => ({ id, path, name, language, isPinned })),
          activeTabId: state.activeTabId,
          rootPath: state.rootPath,
          sidebarWidth: state.sidebarWidth || 260,
          rightPanelWidth: state.rightPanelWidth || 340,
          terminalPanelHeight: state.terminalPanelHeight || 250,
          activeSidebarTab: state.activeSidebarTab || 'files',
          activeRightTab: state.activeRightTab || 'chat',
          gitStatus: { branch: state.gitStatus?.branch },
          chatMessages: state.chatMessages || []
        }
        const res = await window.electron.sessions.save(name, serializableState)
        if (res && res.id) set({ currentSessionName: name })
        return res
      },

      restoreSession: async (id) => {
        if (!window.electron || !window.electron.sessions) {
          console.warn('[Store] sessions API not available in this environment')
          return
        }
        const state = await window.electron.sessions.load(id)
        if (!state) return { error: 'This session could not be read' }
        const { confirmUnsaved } = await import('./utils/fileActions.js')
        if (!(await confirmUnsaved(get().tabs))) return { cancelled: true }
        // A session of another folder: start clean there, with terminals in that folder (UI-32)
        if (state.rootPath && !samePath(state.rootPath, get().rootPath)) {
          const { switchProject } = await import('./utils/workspaceActions.js')
          await switchProject(state.rootPath)
        }

        const restored = (state.tabs || []).map((t) => ({
          ...t,
          isDirty: false,
          // undefined means "load from disk"; databases are shown by their own viewer
          content: isDatabaseFile(t.path) ? '' : undefined,
          savedContent: undefined,
        }))
        set({
          rootPath: state.rootPath || get().rootPath,
          tabs: restored,
          activeTabId: restored.some((t) => t.id === state.activeTabId) ? state.activeTabId : restored[0]?.id ?? null,
          sidebarWidth: state.sidebarWidth || 260,
          rightPanelWidth: state.rightPanelWidth || 340,
          terminalPanelHeight: state.terminalPanelHeight || 250,
          activeSidebarTab: state.activeSidebarTab || 'files',
          activeRightTab: state.activeRightTab || 'chat',
          chatMessages: state.chatMessages || [],
          currentSessionName: state.name || 'Restored Session'
        })
        restored.forEach((t) => get().loadTabContent(t.id))
        if (state.rootPath) {
          const tree = await window.electron.fs.getTree(state.rootPath)
          set({ fileTree: Array.isArray(tree) ? tree : tree?.children || [] })
        }
        return { success: true }
      },

      // CHAT
      chatMessages: [],
      appendChatMessage: (msg) =>
        set((s) => ({ chatMessages: [...s.chatMessages, msg] })),
      cycleTabs: (direction) => {
        const state = get()
        if (state.tabs.length <= 1) return
        const currentIndex = state.tabs.findIndex((t) => t.id === state.activeTabId)
        let nextIndex = (currentIndex + direction) % state.tabs.length
        if (nextIndex < 0) nextIndex = state.tabs.length - 1
        set({ activeTabId: state.tabs[nextIndex].id })
      },

      // Clear also stops what is still running, or its steps and answer would come back
      clearChat: () => {
        get().stopAI()
        set({ agentChanges: [], chatMessages: [], agentMessages: [], agentSteps: [], pendingConfirm: null, agentRunning: false })
      },

      // CHAT REQUESTS from the editor and other panels. Kept here, not sent as DOM events,
      // so a request made while the chat is closed is handled when it opens.
      chatRequests: [], // { kind: 'add' | 'focus' | 'chat' | 'agent', text }
      requestChat: (request) => {
        set((s) => ({ chatRequests: [...s.chatRequests, request] }))
        get().showChat(request.kind === 'agent')
      },
      takeChatRequests: () => {
        const requests = get().chatRequests
        if (requests.length) set({ chatRequests: [] })
        return requests
      },
      showChat: (agent = false) => set((s) => ({
        rightPanelOpen: true,
        activeRightTab: 'chat',
        zenMode: false,
        // These views use the whole width and hide the chat
        activeSidebarTab: FULL_WIDTH_VIEWS.includes(s.activeSidebarTab) ? 'files' : s.activeSidebarTab,
        ...(agent ? { agentMode: 'agent' } : {}),
      })),

      // The chat answer being written; Interrupt and Clear stop it
      chatAbort: null,
      stopAI: () => {
        const { chatAbort, agentRunning } = get()
        chatAbort?.abort()
        if (agentRunning) window.electron?.rag?.interrupt?.()
        set({ chatAbort: null, agentRunning: false, pendingConfirm: null })
      },

      // AGENT
      agentMode: 'chat',
      agentRunning: false,
      agentSteps: [],
      agentChanges: [], // files changed by the current agent task: { path, before, after }
      trustedFolders: {},
      recentFolders: [], // newest first, shown on the welcome screen
      addRecentFolder: (path) => set((s) => ({
        recentFolders: [path, ...s.recentFolders.filter((p) => p !== path)].slice(0, 5),
      })),
      forgetRecentFolder: (path) => set((s) => ({ recentFolders: s.recentFolders.filter((p) => p !== path) })),
      agentMessages: [],
      pendingConfirm: null,

      setAgentMode: (mode) => set({ agentMode: mode }),
      setAgentRunning: (running) => set({ agentRunning: running }),
      clearAgentSteps: () => set({ agentSteps: [], agentChanges: [] }),
      setPendingConfirm: (p) => set({ pendingConfirm: p }),
      
      appendAgentStep: (step) => set((s) => {
        if (step.type === 'done') return { agentRunning: false, pendingConfirm: null }
        if (step.type === 'error') {
          return { agentRunning: false, pendingConfirm: null, agentSteps: [...s.agentSteps, step] }
        }
        // The answer joins the conversation, so the agent remembers it next time
        if (step.type === 'message') {
          return { agentMessages: [...s.agentMessages, { role: 'assistant', content: step.content, isAgentResult: true }] }
        }
        if (step.type === 'needs_confirm') {
          // The agent waits for this answer: show it even when the chat was closed or hidden
          const shown = { rightPanelOpen: true, activeRightTab: 'chat', zenMode: false, agentMode: 'agent',
            activeSidebarTab: FULL_WIDTH_VIEWS.includes(s.activeSidebarTab) ? 'files' : s.activeSidebarTab }
          return { ...shown, pendingConfirm: step, agentSteps: [...s.agentSteps, step] }
        }
        if (step.type === 'tool_result') {
          const newSteps = s.agentSteps.map(st => 
            st.id === step.id
              ? { ...st, status: 'done', result: step.result } 
              : st
          )
          // If the step wasn't found in the map (e.g. results arriving after a refresh), still append it?
          // Usually we want to see the result.
          const existing = s.agentSteps.find(st => st.id === step.id)
          if (!existing) {
            return { agentSteps: [...s.agentSteps, step] }
          }
          return { agentSteps: newSteps }
        }
        return { agentSteps: [...s.agentSteps, step] }
      }),
      
      appendAgentMessage: (msg) => set((s) => ({ agentMessages: [...s.agentMessages, msg] })),
      setAgentMessages: (msgs) => set({ agentMessages: msgs }),

      // ENVIRONMENTS
      activeEnvironment: null,
      availableEnvironments: [],
      envSelectorOpen: false,
      setEnvSelectorOpen: (open) => set({ envSelectorOpen: open }),
      setActiveEnvironment: (env) => set({ activeEnvironment: env }),
      setAvailableEnvironments: (envs) => set({ availableEnvironments: envs }),
      refreshEnvironments: async () => {
        const state = get()
        if (state.rootPath && window.electron && window.electron.env) {
          try {
            const found = await window.electron.env.scan(state.rootPath)
            // The Python of a folder that is not trusted is never started by itself
            const envs = isTrusted(state.rootPath) ? found : found.filter((env) => !pathKey(env.path).startsWith(`${pathKey(state.rootPath)}/`))
            set({ availableEnvironments: envs })
            // The project's own environment comes first in the list
            if (!envs.some((env) => env.id === state.activeEnvironment?.id)) set({ activeEnvironment: envs[0] || null })
          } catch (err) {
            console.error('[Store] Failed to scan environments:', err)
          }
        }
      },

    }),
    {
      name: 'aeres-ide-state',
      partialize: (state) => ({
        // groqApiKey: older versions kept the key here
        editorSettings: { ...state.editorSettings, groqApiKey: undefined },
        trustedFolders: state.trustedFolders,
        presentMode: state.presentMode,
        recentFolders: state.recentFolders,
        theme: state.theme,
        fileIconTheme: state.fileIconTheme,
        productIconTheme: state.productIconTheme,
        sidebarWidth: state.sidebarWidth,
        rightPanelWidth: state.rightPanelWidth,
        profileAvatars: state.profileAvatars,
        terminalPanelHeight: state.terminalPanelHeight,
        // installedExtensions is read from the project folder each time, so it is not kept here
        disabledExtensionsByProject: state.disabledExtensionsByProject,
        disabledExtensionsMigrated: state.disabledExtensionsMigrated,
        // The old list for all projects, kept until it is moved to the first project opened
        ...(state.disabledExtensionsMigrated ? {} : { disabledExtensions: state.disabledExtensions }),
      }),
    }
  )
)
