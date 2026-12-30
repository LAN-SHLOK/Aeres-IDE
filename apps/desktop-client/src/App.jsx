import { toMarkers } from './utils/diagnostics.js'
import { useCallback, useEffect, useState, lazy, Suspense } from 'react'
import AuthModal from './AuthModal.jsx'
import ResizeHandle from './components/ResizeHandle.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import { useStore, FULL_WIDTH_VIEWS, EDITOR_COVERING_VIEWS } from './store.js'
import { detectLanguage } from './utils/langDetect.js'
import { invoke } from '@tauri-apps/api/core'
import { openFolderAndResetTerminals } from './utils/workspaceActions.js'
import { handleGlobalKeys } from './keybindings.js'
import { confirmUnsaved, reloadChangedTabs } from './utils/fileActions.js'
import { startProjectWatcher } from './utils/projectWatcher.js'
import { runCommand } from './commands.js'
import KeybindingModal from './components/Overlays/KeybindingModal.jsx'
import Toast from './components/Overlays/Toast.jsx'
import EditorTabs from './components/Editor/EditorTabs.jsx'

// Sidebars
import FileTree from './components/Sidebar/FileTree.jsx'
const SearchPanel = lazy(() => import('./components/Sidebar/SearchPanel.jsx'))
const GitPanel = lazy(() => import('./components/Git/GitPanel.jsx'))
const ExtensionPanel = lazy(() => import('./components/Sidebar/ExtensionsPanel.jsx'))
const TestingPanel = lazy(() => import('./components/Sidebar/TestingPanel.jsx'))
const DebugPanel = lazy(() => import('./components/Sidebar/DebugPanel.jsx'))

// Main Content
import CodeCanvas from './components/Editor/CodeCanvas.jsx'
const DatabaseViewer = lazy(() => import('./components/Editor/DatabaseViewer.jsx'))
const CompareView = lazy(() => import('./components/Editor/CompareView.jsx'))
const DependencyRadar = lazy(() => import('./components/Panels/DependencyRadar.jsx'))
const CausalBlameMap = lazy(() => import('./components/Panels/CausalBlameMap.jsx'))
const ArchVisualizer = lazy(() => import('./components/Panels/ArchVisualizer.jsx'))
const WorkspaceSunburst = lazy(() => import('./components/Panels/WorkspaceSunburst.jsx'))

// Right Panels
const RagChat = lazy(() => import('./components/Panels/RagChat.jsx'))
const ProblemsPanel = lazy(() => import('./components/Panels/ProblemsPanel.jsx'))
const ContractSnapshot = lazy(() => import('./components/Panels/ContractSnapshot.jsx'))
const TemporalPanel = lazy(() => import('./components/Panels/TemporalPanel.jsx'))
const FocusSessionManager = lazy(() => import('./components/Panels/FocusSessionManager.jsx'))
const WebPreviewPanel = lazy(() => import('./components/Panels/WebPreviewPanel.jsx'))
const ApiSandboxPanel = lazy(() => import('./components/Panels/ApiSandboxPanel.jsx'))
const HealthDashboard = lazy(() => import('./components/Panels/HealthDashboard.jsx').then(m => ({ default: m.HealthDashboard })))

// Overlays & Layout
// Used only when Tauri's own backend does not start in development (npm run dev:backend)
const DEV_BACKEND = 'http://127.0.0.1:8008'

import TitleBar from './components/TitleBar.jsx'
import MainMenuBar from './components/Editor/MainMenuBar.jsx'
import StatusBar from './components/StatusBar.jsx'
import TerminalTabs from './components/Terminal/TerminalTabs.jsx'
import CommandPalette from './components/Overlays/CommandPalette.jsx'
import EnvSelector from './components/Overlays/EnvSelector.jsx'
import QuickOpen from './components/Overlays/QuickOpen.jsx'
import DebugToolbar from './components/Editor/DebugToolbar.jsx'
import AeresSettingsModal from './components/Overlays/AeresSettingsModal.jsx'
import SnippetsModal from './components/Overlays/SnippetsModal.jsx'
import RateLimitModal from './components/Overlays/RateLimitModal.jsx'
import NewProjectWizard from './components/Overlays/NewProjectWizard.jsx'
import { askTrust } from './utils/trust.js'
import OnboardingModal from './components/Overlays/OnboardingModal.jsx'
import { ProductIcon, productIconThemeId } from './utils/productIcons.jsx'
import { useReducedMotion } from './utils/motion.js'
import { startUsageWatcher } from './utils/usageWatcher.js'

const ACTIVITY_ICONS = [
  { id: 'files', icon: <ProductIcon name="files" />, label: 'Files', group: 'main' },
  { id: 'search', icon: <ProductIcon name="search" />, label: 'Search', group: 'main' },
  { id: 'git', icon: <ProductIcon name="git" />, label: 'Git', group: 'main' },
  { id: 'debug', icon: <ProductIcon name="debug" />, label: 'Run', group: 'main' },
  { id: 'extensions', icon: <ProductIcon name="extensions" />, label: 'Extensions', group: 'addons', hint: 'Add languages and tools' },
  { id: 'testing', icon: <ProductIcon name="testing" />, label: 'Tests', group: 'main' },
  { id: 'contract', icon: <ProductIcon name="contract" />, label: 'Function contracts', group: 'understand', hint: 'Recorded calls become tests' },
  { id: 'perf', icon: <ProductIcon name="perf" />, label: 'Performance', group: 'understand', hint: 'Find the slow functions' },
  { id: 'radar', icon: <ProductIcon name="radar" />, label: 'Dependency check', group: 'understand', hint: 'Old or risky packages' },
  { id: 'arch', icon: <ProductIcon name="arch" />, label: 'Architecture map', group: 'understand', hint: 'How your files depend on each other' },
  { id: 'sunburst', icon: <ProductIcon name="sunburst" />, label: 'Project map', group: 'understand', hint: 'Where the code lives, by folder' },
  { id: 'preview', icon: <ProductIcon name="preview" />, label: 'Web preview', group: 'try', hint: 'Your page on phone and desktop sizes' },
  { id: 'api', icon: <ProductIcon name="api" />, label: 'API tester', group: 'try', hint: 'Send requests to your server' },
]


const moreIcon = <ProductIcon name="more" />
const agentIcon = <ProductIcon name="agent" />
const settingsIcon = <ProductIcon name="settings" />

/** One tool in the left dock: an icon with its name always visible (beginners do not guess icons) */
function DockButton({ icon, label, active, onClick, agent = false, pressed, expanded }) {
  const wordsOnly = useStore((s) => productIconThemeId(s.productIconTheme) === 'labels')
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active && pressed === undefined && expanded === undefined ? 'page' : undefined}
      aria-pressed={pressed}
      aria-expanded={expanded}
      className={`aeres-dock-btn flex min-h-[54px] w-full flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 transition-colors duration-100 ${active ? 'is-active' : ''} ${agent ? 'is-agent' : ''}`}
    >
      {icon}
      <span className={`leading-tight text-center ${wordsOnly ? 'text-[14px] py-1' : 'text-[12px]'} ${active ? 'font-bold' : 'font-semibold'}`}>{label}</span>
    </button>
  )
}

// The right panel: chat and agent share one conversation area, so they sit next to Health as equals
const RIGHT_TABS = [
  ['chat', 'Chat', 'Ask questions. Nothing is changed.'],
  ['agent', 'Agent', 'Can edit files and run commands. Asks you first.'],
  ['health', 'Health', 'Project health: problems and risky files'],
]

const MORE_GROUPS = [
  { id: 'understand', title: 'Understand your project' },
  { id: 'try', title: 'Try it out' },
  { id: 'addons', title: 'Add-ons' },
]

/** The tools a beginner needs less often, grouped and explained in a few words */
function MoreToolsMenu({ active, onPick, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div role="dialog" aria-label="More tools" className="aeres-ink-card absolute left-[80px] top-2 z-50 w-[300px] p-2">
        {MORE_GROUPS.map((group) => (
          <div key={group.id} className="py-1">
            <h3 className="font-display px-2 pb-1 pt-1.5 text-[13px] font-bold text-aeres-text">{group.title}</h3>
            {ACTIVITY_ICONS.filter((i) => i.group === group.id).map((item, index) => (
              <button
                key={item.id}
                type="button"
                autoFocus={group.id === MORE_GROUPS[0].id && index === 0}
                onClick={() => onPick(item.id)}
                aria-current={active === item.id ? 'page' : undefined}
                className={`aeres-menu-item flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left ${active === item.id ? 'font-bold' : ''}`}
              >
                <span className="mt-0.5">{item.icon}</span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold">{item.label}</span>
                  {item.hint && <span className="aeres-menu-keys block text-[12px]">{item.hint}</span>}
                </span>
              </button>
            ))}
          </div>
        ))}
        <div className="mx-2 my-1 border-t-2 border-dashed border-aeres-border" />
        <button type="button" onClick={() => onPick('sessions')} className="aeres-menu-item flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-[13px] font-semibold">
          Focus sessions
        </button>
      </div>
    </>
  )
}

export default function App() {
  const authStatus = useStore((s) => s.authStatus)
  const setAuthStatus = useStore((s) => s.setAuthStatus)
  const backendUrl = useStore((s) => s.backendUrl)
  const setBackendUrl = useStore((s) => s.setBackendUrl)
  const sidebarWidth = useStore((s) => s.sidebarWidth)
  const setSidebarWidth = useStore((s) => s.setSidebarWidth)
  const activeSidebarTab = useStore((s) => s.activeSidebarTab)
  const setActiveSidebarTab = useStore((s) => s.setActiveSidebarTab)
  const theme = useStore((s) => s.theme)
  const reduceMotion = useReducedMotion()
  const rightPanelOpen = useStore((s) => s.rightPanelOpen)
  const rightPanelWidth = useStore((s) => s.rightPanelWidth)
  const rawActiveRightTab = useStore((s) => s.activeRightTab)
  const activeRightTab = rawActiveRightTab === 'rag' || rawActiveRightTab === 'agent' ? 'chat' : rawActiveRightTab
  const setActiveRightTab = useStore((s) => s.setActiveRightTab)
  const clearChat = useStore((s) => s.clearChat)
  const agentMode = useStore((s) => s.agentMode)
  const aiBusy = useStore((s) => s.agentRunning || Boolean(s.chatAbort))
  const terminalPanelOpen = useStore((s) => s.terminalPanelOpen)
  const terminalPanelHeight = useStore((s) => s.terminalPanelHeight)
  const setTerminalPanelHeight = useStore((s) => s.setTerminalPanelHeight)
  const rootPath = useStore((s) => s.rootPath)
  const zenMode = useStore((s) => s.zenMode)
  const paletteOpen = useStore((s) => s.paletteOpen)
  const setPaletteOpen = useStore((s) => s.setPaletteOpen)
  const quickOpenOpen = useStore((s) => s.quickOpenOpen)
  const setQuickOpenOpen = useStore((s) => s.setQuickOpenOpen)
  const keybindingsOpen = useStore((s) => s.keybindingsOpen)
  const setKeybindingsOpen = useStore((s) => s.setKeybindingsOpen)
  
  // Track active tab to switch between CodeCanvas and DatabaseViewer
  const activeTabId = useStore((s) => s.activeTabId)
  const [loaded, setLoaded] = useState(false)
  const [termDragging, setTermDragging] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const [aeresSettingsOpen, setAeresSettingsOpen] = useState(null) // { category, tab } | null
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const [rateLimitOpen, setRateLimitOpen] = useState(false)
  const [newProjectWizardOpen, setNewProjectWizardOpen] = useState(false)
  const [apiStatus, setApiStatus] = useState('checking') // 'checking' | 'missing' | 'configured' | 'error'
  const [apiCheckAttempt, setApiCheckAttempt] = useState(0)

  useEffect(() => {
    // Dynamic theme migration: Default existing users (or first-time users) to 'cutie-dark'
    try {
      const localState = localStorage.getItem('aeres-ide-state')
      const moved = localStorage.getItem('aeres-theme-moved') // only once, so Aeres Dark can still be chosen
      localStorage.setItem('aeres-theme-moved', '1')
      if (moved) {
        // keep the user's choice
      } else if (localState) {
        const parsed = JSON.parse(localState)
        if (parsed?.state && (parsed.state.theme === 'dark' || parsed.state.theme === 'aeres' || !parsed.state.theme)) {
          parsed.state.theme = 'cutie-dark'
          localStorage.setItem('aeres-ide-state', JSON.stringify(parsed))
          useStore.setState({ theme: 'cutie-dark' })
        }
      } else {
        useStore.setState({ theme: 'cutie-dark' })
      }
    } catch (err) {
      console.warn('[ThemeMigration] Error:', err)
    }

    const e = window.electron
    if (!e) {
      if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        setAuthStatus({ authenticated: true, email: 'dev-mode@aeres.ide' })
        setBackendUrl('http://127.0.0.1:8000') // Default backend port for local browser testing
      } else {
        setAuthStatus({ authenticated: false, email: null })
      }
      setLoaded(true)
      return
    }
    e.auth.getStatus().then((s) => { setAuthStatus({ authenticated: !!s.authenticated, email: s.email ?? null }); setLoaded(true); })
    if (e.auth.onDeepLink) {
      e.auth.onDeepLink((url) => {
        try {
          const urlObj = new URL(url)
          if (urlObj.pathname.includes('auth') || urlObj.searchParams.has('token')) {
            const token = urlObj.searchParams.get('token')
            const email = urlObj.searchParams.get('email') || 'user@aeres.ide'
            // Any web page can open an aeres:// link: accept it only after "Login" was pressed here
            if (token && !e.auth.takeLoginRequest()) {
              console.warn('[App] Ignored a login link that was not requested from this app')
            } else if (token) {
              e.auth.saveToken(token, email)
              setAuthStatus({ authenticated: true, email })
            }
          }
        } catch (err) {
          console.error('[App] Failed to parse deep link:', err)
        }
      })
    }
    // The backend that Tauri started, in development too. The bridge (agent stream) always
    // uses it, so the panels must as well: an answer to the agent sent to another backend
    // process is lost ("The agent is no longer waiting for this answer").
    let cancelled = false
    const resolvePort = (retries = 20) => {
      invoke('get_backend_port')
        .then((port) => {
          if (cancelled) return
          if (port) {
            setBackendUrl(`http://127.0.0.1:${port}`)
          } else if (retries > 0) {
            setTimeout(() => resolvePort(retries - 1), 1000)
          } else if (import.meta.env.DEV) {
            setBackendUrl(DEV_BACKEND)
          }
        })
        .catch((err) => {
          if (cancelled) return
          if (retries > 0) {
            setTimeout(() => resolvePort(retries - 1), 1000)
          } else if (import.meta.env.DEV) {
            setBackendUrl(DEV_BACKEND)
          } else {
            console.warn('Could not invoke get_backend_port:', err)
          }
        })
    }
    resolvePort()
    return () => { cancelled = true }
  }, [setAuthStatus, setBackendUrl])

  // After login: wait for the backend, and let new users choose their AI once.
  useEffect(() => {
    if (!authStatus.authenticated) return
    let cancelled = false
    setApiStatus('checking')

    const resolveUrl = async () => {
      if (backendUrl) return backendUrl
      const port = await invoke('get_backend_port').catch(() => null)
      if (!port) {
        if (import.meta.env.DEV) return DEV_BACKEND // Tauri's backend is still starting
        throw new Error('Backend port not assigned yet')
      }
      const url = `http://127.0.0.1:${port}`
      if (!cancelled) setBackendUrl(url)
      return url
    }

    const checkKeys = async (retries = 20) => {
      try {
        const url = await resolveUrl()
        const res = await fetch(`${url}/api/keys/`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = await res.json()
        if (cancelled) return
        setApiStatus(data?.is_configured || localStorage.getItem('aeres-ai-chosen') || window.electron?.ai?.getKey('groq') ? 'configured' : 'missing')
      } catch (err) {
        if (cancelled) return
        if (retries > 0) {
          setTimeout(() => checkKeys(retries - 1), 1500)
        } else {
          console.error('[App] Failed to verify API keys:', err)
          setApiStatus('error')
        }
      }
    }

    checkKeys()
    return () => { cancelled = true }
  }, [authStatus.authenticated, backendUrl, apiCheckAttempt, setBackendUrl])

  useEffect(() => {
    if (loaded && authStatus.authenticated && apiStatus === 'configured') askTrust(rootPath)
  }, [loaded, authStatus.authenticated, apiStatus, rootPath])

  // The branch in the status bar belongs to the open folder, also before the Git panel is opened (UI-31)
  useEffect(() => {
    if (!rootPath || !window.electron?.git?.status) return
    let cancelled = false
    window.electron.git.status(rootPath)
      .then((status) => { if (!cancelled && status) useStore.getState().setGitStatus(status) })
      .catch(() => { if (!cancelled) useStore.getState().setGitStatus({ branch: '', files: [], ahead: 0, behind: 0 }) })
    return () => { cancelled = true }
  }, [rootPath])

  // Open tabs follow the disk whatever the sidebar shows (the Explorer only refreshes its tree)
  useEffect(() => startProjectWatcher(window.electron?.fs, rootPath, reloadChangedTabs), [rootPath])

  // The agent's steps are received here, not in the chat: App is always shown, so a question
  // or the end of a task is not lost while the chat is closed or hidden.
  useEffect(() => window.electron?.rag?.onAgentStep?.((step) => useStore.getState().appendAgentStep(step)), [])

  // Messages when an AI model is near its daily limit or used up
  useEffect(() => (authStatus.authenticated ? startUsageWatcher() : undefined), [authStatus.authenticated])

  useEffect(() => {
    // Inject active theme class name to document element for targeted retro styles
    document.documentElement.className = ''
    document.documentElement.classList.add(`theme-${theme}`)
    // The Cutie family shares one look (ink outlines, sticker buttons); each member sets colours only
    if (theme?.startsWith('cutie')) document.documentElement.classList.add('theme-cutie')
    if (reduceMotion) document.documentElement.classList.add('aeres-reduce-motion')

    const THEME_MAPS = {
      'cutie-dark': {
        '--aeres-bg': '#130f26',          // grape night, under the code
        '--aeres-surface': '#1a1533',     // panels
        '--aeres-raised': '#241d45',      // hover, menus
        '--aeres-border': '#342b5c',      // quiet lines inside a panel
        '--aeres-border-strong': '#6a5c9e',
        '--aeres-ink': '#000000',         // outlines and hard shadows
        '--aeres-violet': '#d8b4fe',
        '--aeres-pop': '#d8b4fe',         // filled: open tab, chosen tool, primary button
        '--aeres-strip': '#2a1f3d',       // panel header strips
        '--aeres-strip-text': '#fffdf9',
        '--aeres-statusbar': '#ffb3c1',
        '--aeres-accent-text': '#d8b4fe',
        '--aeres-accent-soft': 'rgba(216, 180, 254, 0.16)',
        '--aeres-pink': '#ffb3c1',
        '--aeres-focus': '#ffb3c1',
        '--aeres-text': '#fffdf9',
        '--aeres-muted': '#b1a8c9',       // 7:1 or more on the panels
        '--aeres-danger': '#ff8a8a',
        '--aeres-warn': '#f5c06b',
      },
      'cutie-light': {
        '--aeres-bg': '#fdfbf7',
        '--aeres-surface': '#f6f0ec',
        '--aeres-raised': '#ffffff',
        '--aeres-border': '#e3d7df',
        '--aeres-border-strong': '#8f7c89',
        '--aeres-ink': '#000000',
        '--aeres-violet': '#c084fc',
        '--aeres-pop': '#ff8ba7',
        '--aeres-strip': '#f5e6f0',
        '--aeres-strip-text': '#4a3060',
        '--aeres-statusbar': '#ff8ba7',
        '--aeres-accent-text': '#7a35c9',   // lavender is too light for text on cream
        '--aeres-accent-soft': 'rgba(122, 53, 201, 0.1)',
        '--aeres-pink': '#ff8ba7',
        '--aeres-focus': '#7a35c9',
        '--aeres-text': '#32283c',
        '--aeres-muted': '#665a73',         // 5.6:1 or more
        '--aeres-danger': '#b42318',
        '--aeres-warn': '#8a5a00',
      },
      // For projectors and bright rooms: white paper, black ink, the largest contrast
      'cutie-paper': {
        '--aeres-bg': '#ffffff',
        '--aeres-surface': '#fff8ee',
        '--aeres-raised': '#ffffff',
        '--aeres-border': '#d9cfc4',
        '--aeres-border-strong': '#6e6458',
        '--aeres-ink': '#000000',
        '--aeres-violet': '#c4a1ff',
        '--aeres-pop': '#ffc2d1',
        '--aeres-strip': '#efe6ff',         // pale lavender, so the pink selection stands out
        '--aeres-strip-text': '#111111',
        '--aeres-statusbar': '#ffd6e0',
        '--aeres-accent-text': '#5b21b6',
        '--aeres-accent-soft': 'rgba(91, 33, 182, 0.1)',
        '--aeres-pink': '#ffc2d1',
        '--aeres-focus': '#5b21b6',
        '--aeres-text': '#111111',
        '--aeres-muted': '#4a4256',         // 9:1 or more
        '--aeres-danger': '#a50e0e',
        '--aeres-warn': '#6b4500',
      },
      // High contrast dark: cream ink on black, for low vision and dim rooms
      'cutie-contrast': {
        '--aeres-bg': '#000000',
        '--aeres-surface': '#0d0a1a',
        '--aeres-raised': '#1a1430',
        '--aeres-border': '#6b5fa8',
        '--aeres-border-strong': '#b9aee6',
        '--aeres-ink': '#fffdf9',
        '--aeres-violet': '#e9d5ff',
        '--aeres-pop': '#e9d5ff',
        '--aeres-strip': '#241a3f',
        '--aeres-strip-text': '#ffffff',
        '--aeres-statusbar': '#ffc2d1',
        '--aeres-accent-text': '#e9d5ff',
        '--aeres-accent-soft': 'rgba(233, 213, 255, 0.18)',
        '--aeres-pink': '#ffc2d1',
        '--aeres-focus': '#ffe066',
        '--aeres-text': '#ffffff',
        '--aeres-muted': '#d6cfe8',         // 12:1 or more
        '--aeres-danger': '#ff9b9b',
        '--aeres-warn': '#ffd27a',
      },
      dark: {
        '--aeres-bg': '#020617',      // slate-955
        '--aeres-surface': '#0f172a', // slate-900
        '--aeres-border': '#1e293b',  // slate-800
        '--aeres-violet': '#7C3AED',  // Matte Violet
        '--aeres-text': '#f1f5f9',    // slate-100
        '--aeres-muted': '#64748b',   // slate-500
      },
      cyberpunk: {
        '--aeres-bg': '#050508',
        '--aeres-surface': '#0d0e15',
        '--aeres-border': '#ff007f',
        '--aeres-violet': '#00ffff',
        '--aeres-text': '#ffffff',
        '--aeres-muted': '#ff007f',
      },
      nord: {
        '--aeres-bg': '#1b222d',
        '--aeres-surface': '#242f41',
        '--aeres-border': '#3b4b64',
        '--aeres-violet': '#88c0d0',
        '--aeres-text': '#e5e9f0',
        '--aeres-muted': '#81a1c1',
      },
      retro: {
        '--aeres-bg': '#0c0f0d',
        '--aeres-surface': '#141a15',
        '--aeres-border': '#1b3a24',
        '--aeres-violet': '#33ff33',
        '--aeres-text': '#d2ffd2',
        '--aeres-muted': '#1b8036',
      },
      solarized: {
        '--aeres-bg': '#001b22',
        '--aeres-surface': '#002b36',
        '--aeres-border': '#073642',
        '--aeres-violet': '#cb4b16',
        '--aeres-text': '#fdf6e3',
        '--aeres-muted': '#859900',
      },
      amethyst: {
        '--aeres-bg': '#0f0b1b',
        '--aeres-surface': '#19132d',
        '--aeres-border': '#331d5c',
        '--aeres-violet': '#a855f7',
        '--aeres-text': '#faf5ff',
        '--aeres-muted': '#7c3aed',
      },
      aeres: {
        '--aeres-bg': '#120e24',      // Cozy dark Y2K grape-indigo (very low eye strain)
        '--aeres-surface': '#1a1532', // Deep pastel grape panel bg
        '--aeres-border': '#ffb3c1',  // Soft soothing pastel pink border
        '--aeres-violet': '#d8b4fe',  // Soothing pastel lavender
        '--aeres-text': '#fffdf9',    // Cozy warm cream text (high contrast, soft feel)
        '--aeres-muted': '#8e85aa',   // Muted lavender slate
      }
    }
    
    const colors = THEME_MAPS[theme] || THEME_MAPS.dark
    // Only Cutie sets some variables, so clear them all first: the stylesheet defaults then apply
    const every = new Set(Object.values(THEME_MAPS).flatMap(Object.keys))
    every.forEach((variable) => document.documentElement.style.removeProperty(variable))
    Object.entries(colors).forEach(([variable, value]) => {
      document.documentElement.style.setProperty(variable, value)
    })
  }, [theme, reduceMotion])

  const zoomLevel = useStore((s) => s.editorSettings.zoomLevel || 0)
  useEffect(() => {
    window.electron?.window?.setZoom?.(zoomLevel).catch((e) => console.warn('[App] Zoom failed:', e))
  }, [zoomLevel])

  // Ask about unsaved files before the window closes
  useEffect(() => {
    if (!window.electron?.window?.onCloseRequested) return
    return window.electron.window.onCloseRequested(() => confirmUnsaved(useStore.getState().tabs))
  }, [])

  // Keyboard shortcuts, before the editor and the panels see the key
  useEffect(() => {
    window.addEventListener('keydown', handleGlobalKeys, true)
    return () => window.removeEventListener('keydown', handleGlobalKeys, true)
  }, [])

  // Custom Event Listeners to receive keyboard triggers from Monaco Editor
  useEffect(() => {
    const handleOpenSettings = (e) => setAeresSettingsOpen(e.detail || {})
    const handleOpenShortcuts = () => setKeybindingsOpen(true)
    const handleOpenExplorer = () => setActiveSidebarTab('files')
    const handleOpenSnippets = () => setSnippetsOpen(true)
    const handleRateLimit = () => setRateLimitOpen(true)
    const handleNewProjectWizard = () => setNewProjectWizardOpen(true)

    document.addEventListener('aeres:open-settings', handleOpenSettings)
    document.addEventListener('aeres:open-shortcuts', handleOpenShortcuts)
    document.addEventListener('aeres:open-explorer', handleOpenExplorer)
    document.addEventListener('aeres:open-snippets', handleOpenSnippets)
    window.addEventListener('aeres:rate-limit-hit', handleRateLimit)
    document.addEventListener('aeres:open-new-project', handleNewProjectWizard)

    return () => {
      document.removeEventListener('aeres:open-settings', handleOpenSettings)
      document.removeEventListener('aeres:open-shortcuts', handleOpenShortcuts)
        document.removeEventListener('aeres:open-explorer', handleOpenExplorer)
          document.removeEventListener('aeres:open-snippets', handleOpenSnippets)
      window.removeEventListener('aeres:rate-limit-hit', handleRateLimit)
        document.removeEventListener('aeres:open-new-project', handleNewProjectWizard)
      }
  }, [setActiveSidebarTab, setKeybindingsOpen])


  useEffect(() => {
    if (!termDragging) return
    const onMove = (e) => {
      const newH = window.innerHeight - e.clientY - 22
      setTerminalPanelHeight(Math.max(100, Math.min(newH, 600)))
    }
    const onUp = () => setTermDragging(false)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); }
  }, [termDragging, setTerminalPanelHeight])

  // GLOBAL LSP Diagnostics Listener
  useEffect(() => {
    const e = window.electron
    if (!e?.lsp?.onDiagnostics) return

    const off = e.lsp.onDiagnostics(({ uri, diagnostics }) => {
      let filePath = uri
      if (uri.startsWith('file:///')) {
        filePath = uri.slice(8)
        filePath = decodeURIComponent(filePath)
        filePath = filePath.replace(/\//g, '\\')
        // Normalize Windows drive letter to (e.g., c:\ -> C:\) to match tab paths
        if (filePath.match(/^[a-z]:\\/)) {
          filePath = filePath.charAt(0).toUpperCase() + filePath.slice(1)
        }
      }
      
      // RUN-28: accepts language-server and save-check shapes
      const markers = toMarkers(diagnostics)
      
      useStore.getState().setDiagnostics(filePath, markers)
    })
    
    return () => off()
  }, [])

  // The window has no system frame: the screens before the IDE need their own bar to move,
  // minimise and close the window (UI-26). It sits above their full-window overlays.
  const framed = (screen) => (
    <>
      {screen}
      <div className="fixed inset-x-0 top-0 z-[10000]"><TitleBar minimal /></div>
    </>
  )
  const earlyScreen = (() => {
    if (!loaded) return <div className="flex h-screen items-center justify-center bg-slate-950 text-slate-500">Loading Aeres…</div>
    if (!authStatus.authenticated) return <div className="h-screen w-screen bg-slate-950"><AuthModal onCheckAgain={() => window.location.reload()} /></div>
    if (apiStatus === 'checking') {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center bg-aeres-bg text-aeres-muted gap-3">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-pink-400 border-t-transparent" />
        <p className="text-sm font-medium">Starting Aeres AI engine & checking API configuration…</p>
      </div>
    )
    }
    if (apiStatus === 'error') {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center bg-aeres-bg text-center px-6 gap-4">
        <h2 className="text-xl font-bold text-white">Could not reach the Aeres AI backend</h2>
        <p className="text-sm text-aeres-muted max-w-md">
          The local backend did not answer yet. It can take a minute on the first start.
        </p>
        <button
          type="button"
          onClick={() => setApiCheckAttempt((n) => n + 1)}
          className="btn-aeres bg-aeres-violet min-h-[36px] px-6 text-[14px]"
        >
          Retry
        </button>
      </div>
    )
    }
    if (apiStatus === 'missing') {
    return (
      <div className="h-screen w-screen bg-aeres-bg">
        <OnboardingModal onComplete={() => { localStorage.setItem('aeres-ai-chosen', '1'); setApiStatus('configured') }} />
      </div>
    )
    }

    return null
  })()
  if (earlyScreen) return framed(earlyScreen)

  // The chat never squeezes the editor below 420 px; the saved width comes back when there is room
  const sidebarShown = !zenMode && !EDITOR_COVERING_VIEWS.includes(activeSidebarTab)
  // The editor keeps at least 420 px. 76 is the dock, 24 the frame around the workspace.
  const RIGHT_MIN = 280
  const rightMax = Math.max(RIGHT_MIN, Math.min(900, windowWidth - 76 - 24 - (sidebarShown ? sidebarWidth : 0) - 420))
  const rightWidth = Math.max(RIGHT_MIN, Math.min(rightPanelWidth, rightMax))
  const rightShown = !zenMode && rightPanelOpen && !(FULL_WIDTH_VIEWS.includes(activeSidebarTab) || activeRightTab === 'causemap')
  const sidebarMax = Math.max(170, Math.min(600, windowWidth - 76 - 24 - (rightShown ? rightWidth : 0) - 420))

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-aeres-bg font-sans text-aeres-text">
      {/* Title bar, with the menus inside it (one bar, not two) */}
      <TitleBar menus={<MainMenuBar />} />

      {/* The workspace: one frame, panels divided by lines */}
      <div className={`aeres-workspace relative flex min-h-0 flex-1 overflow-hidden ${zenMode ? 'is-zen' : ''}`}>
        {/* 2. LEFT DOCK: labelled tools, the agent, and the rest under More tools */}
        <nav aria-label="Tools" className="aeres-dock relative z-20 flex w-[76px] shrink-0 flex-col items-stretch gap-1 border-r border-aeres-border bg-aeres-surface px-1.5 py-2">
          {ACTIVITY_ICONS.filter((item) => item.group === 'main').map((item) => (
            <DockButton
              key={item.id}
              icon={item.icon}
              label={item.label}
              active={activeSidebarTab === item.id}
              onClick={() => setActiveSidebarTab(item.id)}
            />
          ))}
          <DockButton
            icon={moreIcon}
            label="More tools"
            active={moreOpen || activeSidebarTab === 'sessions' || ACTIVITY_ICONS.some((i) => i.group !== 'main' && i.id === activeSidebarTab)}
            expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          />
          <div className="mx-1 my-1 border-t-2 border-dashed border-aeres-border" />
          <DockButton
            icon={agentIcon}
            label="Ask Aeres"
            agent
            active={rightPanelOpen && activeRightTab === 'chat'}
            pressed={rightPanelOpen && activeRightTab === 'chat'}
            onClick={() => useStore.setState(rightPanelOpen && activeRightTab === 'chat' ? { rightPanelOpen: false } : { rightPanelOpen: true, activeRightTab: 'chat' })}
          />
          <div className="flex-1" />
          <DockButton
            icon={settingsIcon}
            label="Settings"
            active={settingsOpen}
            expanded={settingsOpen}
            onClick={() => setSettingsOpen(!settingsOpen)}
          />
          {moreOpen && (
            <MoreToolsMenu
              active={activeSidebarTab}
              onPick={(id) => { setMoreOpen(false); setActiveSidebarTab(id) }}
              onClose={() => setMoreOpen(false)}
            />
          )}
          {settingsOpen && (
            <>
              {/* Click-away backdrop */}
              <div className="fixed inset-0 z-40 bg-transparent" onClick={() => setSettingsOpen(false)} />
              
              {/* Settings menu */}
              <div role="menu" aria-label="Settings" className="aeres-ink-card absolute left-[80px] bottom-2 z-50 w-64 p-1 text-[13px] pointer-events-auto">
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false)
                    setAeresSettingsOpen({})
                  }}
                  className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                >
                  <span>Settings</span>
                  <span className="aeres-menu-keys text-[12px]">Ctrl+,</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false)
                    setAeresSettingsOpen({ category: 'chat' })
                  }}
                  className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                >
                  <span>AI service and keys</span>
                </button>

                <div className="mx-2 my-1 border-t-2 border-dashed border-aeres-border" />

                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false)
                    setActiveSidebarTab('extensions')
                  }}
                  className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                >
                  <span>Extensions</span>
                  <span className="aeres-menu-keys text-[12px]">Ctrl+Shift+X</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false)
                    setKeybindingsOpen(true)
                  }}
                  className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                >
                  <span>Keyboard shortcuts</span>
                  <span className="aeres-menu-keys text-[12px]">Ctrl+K Ctrl+S</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false)
                    setSnippetsOpen(true)
                  }}
                  className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                >
                  <span>Snippets</span>
                </button>

                <div className="mx-2 my-1 border-t-2 border-dashed border-aeres-border" />

                <div className="relative group/theme">
                  <button
                    type="button"
                    className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                  >
                    <span>Themes</span>
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="opacity-60"><path d="m9 18 6-6-6-6"/></svg>
                  </button>
                  
                  {/* Theme submenu */}
                  <div className="aeres-ink-card absolute left-full bottom-0 ml-1 hidden group-hover/theme:block group-focus-within/theme:block z-[2000] w-56 p-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsOpen(false)
                        setAeresSettingsOpen({ category: 'themes', tab: 'color' })
                      }}
                      className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                    >
                      <span>Colour theme</span>
                      <span className="aeres-menu-keys text-[12px]">Ctrl+K Ctrl+T</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsOpen(false)
                        setAeresSettingsOpen({ category: 'themes', tab: 'fileIcons' })
                      }}
                      className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                    >
                      <span>File icons</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsOpen(false)
                        setAeresSettingsOpen({ category: 'themes', tab: 'productIcons' })
                      }}
                      className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                    >
                      <span>Product icons</span>
                    </button>
                  </div>
                </div>

                <div className="mx-2 my-1 border-t-2 border-dashed border-aeres-border" />

                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false)
                    runCommand('updates')
                  }}
                  className="aeres-menu-item w-full text-left px-3 py-2 rounded-lg flex justify-between items-center"
                >
                  <span>Check for updates</span>
                </button>
              </div>
            </>
          )}
        </nav>

        {/* 2. SIDEBAR */}
        {!zenMode && !EDITOR_COVERING_VIEWS.includes(activeSidebarTab) && (
          <div className="relative flex shrink-0 flex-col overflow-hidden border-r border-aeres-border bg-aeres-surface aeres-layout-sidebar" style={{ width: sidebarWidth }}>
            <div className="aeres-strip">
              <h2 className="aeres-panel-title">{ACTIVITY_ICONS.find(i => i.id === activeSidebarTab)?.label || (activeSidebarTab === 'sessions' ? 'Focus sessions' : 'Files')}</h2>
            </div>
            <div className="flex-1 overflow-y-auto">
              <ErrorBoundary label="Sidebar">
                <Suspense fallback={<div className="p-4 text-xs text-slate-500">Loading panel...</div>}>
                  {activeSidebarTab === 'files' && <FileTree />}
                  {activeSidebarTab === 'search' && <SearchPanel />}
                  {activeSidebarTab === 'git' && <GitPanel />}
                  {activeSidebarTab === 'debug' && <DebugPanel />}
                  {activeSidebarTab === 'extensions' && <ExtensionPanel />}
                  {activeSidebarTab === 'testing' && <TestingPanel />}
                  {activeSidebarTab === 'contract' && <ContractSnapshot />}
                  {activeSidebarTab === 'sessions' && <FocusSessionManager />}
                </Suspense>
              </ErrorBoundary>
            </div>
            <ResizeHandle
              edge="right"
              label="Resize side panel"
              width={sidebarWidth}
              min={170}
              max={sidebarMax}
              defaultWidth={260}
              onResize={setSidebarWidth}
            />
          </div>
        )}

        {/* 3. MAIN CODE CANVAS / DASHBOARDS */}
        <div className="flex min-w-0 flex-1 flex-col bg-aeres-bg aeres-layout-editor-canvas">
          <div className="flex-1 min-h-0 relative">
            <ErrorBoundary label="Main Content">
              <Suspense fallback={<div className="flex h-full items-center justify-center text-slate-500">Loading editor...</div>}>
                 {activeSidebarTab === 'radar' ? <DependencyRadar /> : 
                  activeSidebarTab === 'arch' ? <ArchVisualizer /> :
                  activeSidebarTab === 'perf' ? <TemporalPanel /> :
                  activeSidebarTab === 'sunburst' ? <WorkspaceSunburst /> :
                  activeSidebarTab === 'preview' ? <WebPreviewPanel /> :
                  activeSidebarTab === 'api' ? <ApiSandboxPanel /> :
                  activeRightTab === 'causemap' ? <CausalBlameMap /> : 
                  (() => {
                     const _at = useStore.getState().tabs.find(t => t.id === activeTabId)
                     const withTabs = (view) => <div className="flex h-full flex-col"><EditorTabs /><div className="min-h-0 flex-1">{view}</div></div>
                     if (_at?.compare) return withTabs(<CompareView tab={_at} />)
                     const _name = _at?.name?.toLowerCase() || ''
                     if (['.db','.sqlite','.sqlite3','.s3db','.sl3'].some(ext => _name.endsWith(ext))) return withTabs(<DatabaseViewer />)
                     return <CodeCanvas />
                   })()}
              </Suspense>
            </ErrorBoundary>
          </div>

          {/* 5. BOTTOM PANEL */}
          {!zenMode && terminalPanelOpen && (
            <div className="flex flex-col shrink-0 z-10">
              <div role="separator" aria-orientation="horizontal" aria-label="Resize terminal" className="h-1.5 shrink-0 cursor-ns-resize bg-transparent hover:bg-aeres-violet/60 transition" onMouseDown={() => setTermDragging(true)} />
              <div className="aeres-terminal border-t border-aeres-border bg-aeres-surface" style={{ height: terminalPanelHeight }}>
                <TerminalTabs />
              </div>
            </div>
          )}
        </div>

        {/* 4. OVERLAYS / RIGHT PANELS */}
        {rightShown && (
          <aside aria-label="Aeres" className="relative shrink-0 overflow-hidden border-l border-aeres-border bg-aeres-surface z-20 aeres-layout-right-panel" style={{ width: rightWidth }}>
            <div className="aeres-strip justify-between px-2">
              <div role="tablist" aria-label="Right panel" className="flex items-center gap-1.5">
                {RIGHT_TABS.map(([id, label, title]) => {
                  const selected = id === 'health' ? activeRightTab === 'health' : activeRightTab === 'chat' && agentMode === id
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      title={title}
                      aria-selected={selected}
                      disabled={id !== 'health' && !selected && aiBusy}
                      onClick={() => {
                        if (id === 'health') return setActiveRightTab('health')
                        setActiveRightTab('chat')
                        useStore.getState().setAgentMode(id)
                      }}
                      className="aeres-sticker h-7 px-3 text-[13px] disabled:opacity-50"
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
              <div className="flex items-center gap-1">
                {activeRightTab === 'chat' && (
                  <button type="button" onClick={clearChat} title="Start a new chat. The current one is cleared." className="rounded-lg px-2 py-1 text-[13px] font-semibold hover:underline underline-offset-4">
                    New chat
                  </button>
                )}
                <button type="button" aria-label="Close panel" title="Close panel" onClick={() => useStore.setState({ rightPanelOpen: false })} className="aeres-sticker h-7 w-7 p-0">
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8"/></svg>
                </button>
              </div>
            </div>
            <div className="h-[calc(100%-2.5rem)]">
              <ErrorBoundary label="Right Panel">
                <Suspense fallback={<div className="p-4 text-xs text-slate-500">Loading panel...</div>}>
                  {activeRightTab === 'chat' && <RagChat key={activeRightTab} initialMode={activeRightTab} />}
                  {activeRightTab === 'health' && <HealthDashboard />}
                </Suspense>
              </ErrorBoundary>
            </div>
            <ResizeHandle
              edge="left"
              label="Resize chat panel"
              width={rightWidth}
              min={RIGHT_MIN}
              max={rightMax}
              defaultWidth={380}
              onResize={(w) => useStore.getState().setRightPanelWidth(w)}
              onCollapse={() => useStore.setState({ rightPanelOpen: false })}
            />
          </aside>
        )}
      </div>

      {/* 5. STATUS BAR */}
      {!zenMode && <StatusBar />}

      {/* OVERLAYS */}
      <DebugToolbar />
      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
      <EnvSelector />
      {quickOpenOpen && <QuickOpen onClose={() => setQuickOpenOpen(false)} />}
      
      {/* Aeres IDE Settings Overlay Panels */}
      {aeresSettingsOpen && (
        <AeresSettingsModal 
          onClose={() => setAeresSettingsOpen(null)} 
          initialCategory={aeresSettingsOpen.category}
          initialTab={aeresSettingsOpen.tab}
        />
      )}
      {keybindingsOpen && <KeybindingModal onClose={() => setKeybindingsOpen(false)} />}
      <Toast />
      {snippetsOpen && <SnippetsModal onClose={() => setSnippetsOpen(false)} />}
      {rateLimitOpen && <RateLimitModal onClose={() => setRateLimitOpen(false)} />}
      {newProjectWizardOpen && <NewProjectWizard onClose={() => setNewProjectWizardOpen(false)} />}
    </div>
  )
}
