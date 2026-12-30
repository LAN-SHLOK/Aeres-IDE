import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../../store.js'
import AiSettings from './AiSettings.jsx'
import ProfileUsage from './ProfileUsage.jsx'
import { SETTING_DEFAULTS, setting } from '../../utils/settingsDefaults.js'
import { FILE_ICON_THEMES, fileIconThemeId, getFileIcon } from '../../utils/getFileIcon.jsx'
import { PRODUCT_ICON_THEMES, productIconThemeId, ProductIcon } from '../../utils/productIcons.jsx'
import { runCommand } from '../../commands.js'

// Colour themes with a small preview: background, panel, pop colour, text
export const THEME_OPTIONS = [
  { id: 'cutie-dark', name: 'Cutie dark', hint: 'Grape night with lavender', colors: ['#130f26', '#1a1533', '#d8b4fe', '#fffdf9'] },
  { id: 'cutie-light', name: 'Cutie light', hint: 'Cream paper with pink', colors: ['#fdfbf7', '#f6f0ec', '#ff8ba7', '#32283c'] },
  { id: 'cutie-paper', name: 'Cutie paper', hint: 'For projectors and bright rooms', colors: ['#ffffff', '#fff8ee', '#ffc2d1', '#111111'] },
  { id: 'cutie-contrast', name: 'Cutie high contrast', hint: 'Cream ink on black, for low vision', colors: ['#000000', '#0d0a1a', '#e9d5ff', '#ffffff'] },
  { id: 'dark', name: 'Aeres dark', hint: 'Plain slate, no outlines', colors: ['#020617', '#0f172a', '#7C3AED', '#f1f5f9'] },
  { id: 'nord', name: 'Nordic frost', hint: 'Cool blue grey', colors: ['#1b222d', '#242f41', '#88c0d0', '#e5e9f0'] },
  { id: 'solarized', name: 'Solar abyss', hint: 'Deep teal with orange', colors: ['#001b22', '#002b36', '#cb4b16', '#fdf6e3'] },
  { id: 'amethyst', name: 'Amethyst', hint: 'Purple night', colors: ['#0f0b1b', '#19132d', '#a855f7', '#faf5ff'] },
  { id: 'retro', name: 'Retro green', hint: 'Old green screen', colors: ['#0c0f0d', '#141a15', '#33ff33', '#d2ffd2'] },
  { id: 'cyberpunk', name: 'Neon cyber', hint: 'Cyan and hot pink', colors: ['#050508', '#0d0e15', '#00ffff', '#ffffff'] },
  { id: 'aeres', name: 'Aeres cyber', hint: 'Grape with pink lines', colors: ['#120e24', '#1a1532', '#d8b4fe', '#fffdf9'] },
]

const FONT_OPTIONS = [
  { id: "'JetBrains Mono', monospace", name: 'JetBrains Mono' },
  { id: "'Fira Code', monospace", name: 'Fira Code' },
  { id: "'Source Code Pro', monospace", name: 'Source Code Pro' },
  { id: "'Cascadia Code', monospace", name: 'Cascadia Code (Windows)' },
  { id: "Consolas, monospace", name: 'Consolas (Windows)' },
  { id: 'monospace', name: 'System monospace' },
]

const CATEGORIES = [
  { id: 'common', name: 'Most used' },
  { id: 'appearance', name: 'Appearance' },
  { id: 'editor', name: 'Editor' },
  { id: 'cursor', name: 'Cursor and scrolling' },
  { id: 'suggest', name: 'Typing help' },
  { id: 'files', name: 'Files and saving' },
  { id: 'terminal', name: 'Terminal' },
  { id: 'ai', name: 'AI' },
  { id: 'profile', name: 'Profile and AI usage' },
  { id: 'access', name: 'Accessibility' },
  { id: 'guide', name: 'Shortcuts and help' },
]

const opts = (...pairs) => pairs.map(([id, name]) => ({ id, name }))

// Every setting: where it shows, what it is called, what it does, and its control
const SETTINGS = [
  // Most used
  { key: 'fontSize', cat: ['common', 'editor'], label: 'Code text size', help: 'Size of the code in the editor, in pixels.', type: 'number', min: 8, max: 40 },
  { key: 'autoSave', cat: ['common', 'files'], label: 'Auto save', help: 'Save files by themselves, so you do not lose work.', type: 'select', options: opts(['off', 'Off: save with Ctrl+S'], ['afterDelay', 'A moment after you stop typing'], ['onFocusChange', 'When you leave the editor'], ['onWindowChange', 'When you switch to another window']) },
  { key: 'formatOnSave', cat: ['common', 'files'], label: 'Tidy up the code when saving', help: 'Fix the spacing and indents when you press Ctrl+S. Works for JavaScript, TypeScript, JSON, HTML and CSS.', type: 'toggle' },
  { key: 'wordWrap', cat: ['common', 'editor'], label: 'Wrap long lines', help: 'Show long lines on several rows instead of scrolling sideways.', type: 'select', options: opts(['off', 'Off'], ['on', 'At the window edge'], ['wordWrapColumn', 'At a column'], ['bounded', 'At the window edge or the column, whichever comes first']) },
  { key: 'minimap', cat: ['common', 'editor'], label: 'Code overview on the right', help: 'A tiny picture of the whole file on the right edge of the editor.', type: 'toggle' },
  // Appearance
  { key: 'theme', cat: ['appearance'], label: 'Colour theme', help: 'Colours of the whole app, the code and the terminal.', type: 'themes', store: true },
  { key: 'fileIconTheme', cat: ['appearance'], label: 'File icons', help: 'The icons in front of file names in Files, tabs and Go to a file.', type: 'fileIcons', store: true },
  { key: 'productIconTheme', cat: ['appearance'], label: 'Tool icons', help: 'The icons of the tools in the left bar and the More tools menu.', type: 'productIcons', store: true },
  { key: 'zoomLevel', cat: ['appearance', 'access'], label: 'Zoom the whole window', help: '0 is normal size. 1 is about 20 percent bigger, -1 smaller.', type: 'number', min: -3, max: 5 },
  // Editor
  { key: 'fontFamily', cat: ['editor'], label: 'Code font', help: 'The font used for code.', type: 'select', options: FONT_OPTIONS },
  { key: 'lineHeight', cat: ['editor'], label: 'Line spacing', help: 'Space between code lines. 1.6 means 1.6 times the text size.', type: 'number', min: 1, max: 3, step: 0.1 },
  { key: 'fontLigatures', cat: ['editor'], label: 'Joined symbols', help: 'Draw pairs like => and != as one symbol, in fonts that have them (Fira Code, JetBrains Mono, Cascadia Code).', type: 'toggle' },
  { key: 'tabSize', cat: ['editor'], label: 'Tab size', help: 'How many spaces one indent level is.', type: 'select', options: opts([2, '2 spaces'], [4, '4 spaces'], [8, '8 spaces']), number: true },
  { key: 'useSpaces', cat: ['editor'], label: 'Indent with spaces', help: 'Pressing Tab puts spaces. Off: it puts a tab character. Python projects usually use 4 spaces.', type: 'toggle' },
  { key: 'wordWrapColumn', cat: ['editor'], label: 'Wrap column', help: 'Where lines wrap when Wrap long lines is set to a column.', type: 'number', min: 40, max: 200 },
  { key: 'ruler', cat: ['editor'], label: 'Guide line at column', help: 'A thin vertical line that shows where a line gets too long. 0 hides it. 80 or 100 are common.', type: 'number', min: 0, max: 200 },
  { key: 'lineNumbers', cat: ['editor'], label: 'Line numbers', help: 'Numbers on the left of the code. Relative counts from the line you are on.', type: 'select', options: opts(['on', 'On'], ['relative', 'Relative'], ['off', 'Off']) },
  { key: 'renderWhitespace', cat: ['editor'], label: 'Show spaces and tabs', help: 'Draw small dots for spaces, so you can see wrong indents.', type: 'select', options: opts(['none', 'Never'], ['selection', 'In selected text'], ['boundary', 'Except single spaces between words'], ['all', 'Always']) },
  { key: 'renderLineHighlight', cat: ['editor'], label: 'Highlight the current line', help: 'Mark the line the cursor is on.', type: 'select', options: opts(['all', 'Line and its number'], ['line', 'Line only'], ['gutter', 'Number only'], ['none', 'Off']) },
  { key: 'bracketPairColorization', cat: ['editor'], label: 'Coloured bracket pairs', help: 'Give matching brackets the same colour, so you can see which ones belong together.', type: 'toggle' },
  { key: 'indentGuides', cat: ['editor'], label: 'Indent guide lines', help: 'Thin lines that show the indent levels of blocks.', type: 'toggle' },
  { key: 'folding', cat: ['editor'], label: 'Fold blocks', help: 'Small arrows next to line numbers that hide and show blocks of code.', type: 'toggle' },
  { key: 'stickyScroll', cat: ['editor'], label: 'Keep the current function at the top', help: 'While you scroll, the name of the function or class you are in stays visible at the top.', type: 'toggle' },
  // Cursor and scrolling
  { key: 'cursorStyle', cat: ['cursor'], label: 'Cursor shape', help: 'How the text cursor looks.', type: 'select', options: opts(['line', 'Thin line'], ['block', 'Block'], ['underline', 'Underline'], ['line-thin', 'Very thin line']) },
  { key: 'cursorBlinking', cat: ['cursor'], label: 'Cursor blinking', help: 'How the cursor blinks. Solid does not blink.', type: 'select', options: opts(['smooth', 'Smooth'], ['blink', 'Blink'], ['phase', 'Fade'], ['expand', 'Grow'], ['solid', 'Solid, no blinking']) },
  { key: 'smoothCaret', cat: ['cursor'], label: 'Smooth cursor movement', help: 'The cursor glides to its new place instead of jumping.', type: 'toggle' },
  { key: 'smoothScrolling', cat: ['cursor'], label: 'Smooth scrolling', help: 'Scroll the editor with a short animation.', type: 'toggle' },
  { key: 'mouseWheelZoom', cat: ['cursor'], label: 'Zoom code with Ctrl and the mouse wheel', help: 'Hold Ctrl and turn the wheel to make the code bigger or smaller.', type: 'toggle' },
  { key: 'scrollBeyondLastLine', cat: ['cursor'], label: 'Scroll past the last line', help: 'Lets you scroll so the last line can sit at the top of the editor.', type: 'toggle' },
  // Typing help
  { key: 'quickSuggestions', cat: ['suggest'], label: 'Suggestions while typing', help: 'Show a list of names and words you can pick while you type.', type: 'toggle' },
  { key: 'autoClosingBrackets', cat: ['suggest'], label: 'Close brackets and quotes', help: 'Type ( and get ) too. Same for [ ], { } and quotes.', type: 'select', options: opts(['always', 'Always'], ['languageDefined', 'When the language says so'], ['never', 'Never']) },
  { key: 'formatOnPaste', cat: ['suggest'], label: 'Tidy up pasted code', help: 'Fix the indents of code you paste.', type: 'toggle' },
  { key: 'formatOnType', cat: ['suggest'], label: 'Tidy up while typing', help: 'Fix the indent of a line when you finish it.', type: 'toggle' },
  { key: 'chatSuggestions', cat: ['suggest', 'ai'], label: 'AI suggestions in the editor', help: 'The AI suggests the rest of a line while you type. Press Tab to take it. Uses your AI key.', type: 'toggle' },
  // Files
  { key: 'autoSaveDelay', cat: ['files'], label: 'Auto save delay', help: 'How long to wait after your last key before saving, in milliseconds (1000 is one second). Used when Auto save is set to a moment after you stop typing.', type: 'number', min: 200, max: 10000, step: 100 },
  { key: 'trimTrailingWhitespace', cat: ['files'], label: 'Remove spaces at line ends when saving', help: 'Delete invisible spaces at the end of lines when you press Ctrl+S.', type: 'toggle' },
  { key: 'insertFinalNewline', cat: ['files'], label: 'End files with an empty line', help: 'Add a line break at the end of the file when saving, if it is missing. Many tools expect it.', type: 'toggle' },
  // Terminal
  { key: 'terminalDefaultProfile', cat: ['terminal'], label: 'Default terminal', help: 'What the + button and New Terminal open. Commands that Aeres runs for you, like Run or tests, still use the automatic one.', type: 'select', options: opts(['auto', 'Automatic: PowerShell on Windows, bash elsewhere'], ['powershell', 'PowerShell'], ['cmd', 'Command Prompt']), profiles: true },
  { key: 'terminalFontSize', cat: ['terminal'], label: 'Terminal text size', help: 'Size of the text in the terminal, in pixels.', type: 'number', min: 8, max: 32 },
  { key: 'terminalLineHeight', cat: ['terminal'], label: 'Terminal line spacing', help: 'Space between terminal lines.', type: 'number', min: 1, max: 2.5, step: 0.1 },
  { key: 'terminalCursorStyle', cat: ['terminal'], label: 'Terminal cursor shape', help: 'How the terminal cursor looks.', type: 'select', options: opts(['block', 'Block'], ['bar', 'Bar'], ['underline', 'Underline']) },
  { key: 'terminalCursorBlink', cat: ['terminal'], label: 'Terminal cursor blinks', help: 'Turn off if the blinking distracts you.', type: 'toggle' },
  { key: 'terminalScrollback', cat: ['terminal'], label: 'Lines kept in the terminal', help: 'How many old lines you can scroll back to.', type: 'number', min: 500, max: 100000, step: 500 },
  // AI
  { key: 'answerAnimation', cat: ['ai', 'access'], label: 'How answers appear', help: 'Typewriter shows the answer a few words at a time, so it is easier to follow. Instant shows it at once.', type: 'select', options: opts(['typewriter', 'Typewriter'], ['instant', 'Instant']) },
  { key: 'typewriterSpeed', cat: ['ai'], label: 'Typewriter speed', help: 'How fast answers are written out.', type: 'select', options: opts(['slow', 'Slow, easy to read along'], ['normal', 'Normal'], ['fast', 'Fast']) },
  { key: 'answerStyle', cat: ['ai'], label: 'Answer style', help: 'Organised answers start with a one-line summary, then steps, code and a short recap. Short answers keep to a few lines.', type: 'select', options: opts(['organised', 'Organised: summary, steps, code, recap'], ['short', 'Short and direct'], ['detailed', 'Detailed, explains every step']) },
  { key: 'ai', cat: ['ai'], label: 'AI service and model', help: 'Which AI answers in Chat, the Agent and the editor suggestions. Your key is kept in the Windows password store.', type: 'ai' },
  // Accessibility
  { key: 'reduceMotion', cat: ['access'], label: 'Reduce motion', help: 'Stop animations and the typewriter effect. Windows can also ask for this in its own settings; Aeres follows that too.', type: 'toggle' },
  { key: 'present', cat: ['access', 'appearance'], label: 'Present mode', help: 'For projectors and screen sharing: the paper theme and bigger text. Press again to go back. Shortcut: Ctrl+K P.', type: 'action', action: 'present', button: 'Turn Present mode on or off' },
  // Help
  { key: 'shortcuts', cat: ['guide'], label: 'Keyboard shortcuts', help: 'See and change every keyboard shortcut.', type: 'action', action: 'shortcuts', button: 'Open keyboard shortcuts' },
  { key: 'snippets', cat: ['guide'], label: 'Code snippets', help: 'Short words that expand into code you use often.', type: 'action', action: 'snippets', button: 'Open snippets' },
]

const field = 'h-9 rounded-xl border-2 border-aeres-ink bg-aeres-bg px-3 text-[13px] font-semibold text-aeres-text shadow-[2px_2px_0_var(--aeres-ink)] outline-none'

function Toggle({ checked, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-7 w-12 shrink-0 rounded-full border-2 border-aeres-ink transition-colors duration-150 ${checked ? 'bg-aeres-violet' : 'bg-aeres-bg'}`}
    >
      <span className={`absolute top-[3px] h-[18px] w-[18px] rounded-full border-2 border-aeres-ink bg-white transition-[left] duration-150 ${checked ? 'left-[23px]' : 'left-[3px]'}`} />
      <span className="sr-only">{checked ? 'On' : 'Off'}</span>
    </button>
  )
}

function Card({ selected, onClick, children, label }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={label}
      onClick={onClick}
      className={`aeres-sticker flex-col items-stretch gap-2 p-2.5 text-left ${selected ? 'is-on' : ''}`}
    >
      {children}
    </button>
  )
}

const SAMPLE_FILES = ['app.py', 'index.js', 'style.css', 'README.md', 'package.json']

export default function AeresSettingsModal({ onClose, initialCategory, initialTab }) {
  // Old links still open the right place
  const startCategory = { commonlyUsed: 'common', themes: 'appearance', textEditor: 'editor', window: 'appearance', chat: 'ai', userGuide: 'guide' }[initialCategory] || initialCategory || 'common'
  const [category, setCategory] = useState(startCategory)
  const [query, setQuery] = useState('')
  const [confirmReset, setConfirmReset] = useState(false)

  const theme = useStore((s) => s.theme)
  const fileIconTheme = useStore((s) => s.fileIconTheme)
  const productIconTheme = useStore((s) => s.productIconTheme)
  const settings = useStore((s) => s.editorSettings)
  const setSetting = useStore((s) => s.setEditorSetting)

  // Default terminal: the terminals this computer has, found by the app
  const [terminalProfiles, setTerminalProfiles] = useState(null)
  useEffect(() => {
    let live = true
    window.electron?.terminal?.profiles?.().then((list) => { if (live && list?.length) setTerminalProfiles(list) }).catch(() => {})
    return () => { live = false }
  }, [])
  const optionsOf = (item) => {
    if (!item.profiles || !terminalProfiles) return item.options
    const list = [item.options[0], ...terminalProfiles.filter((p) => p.available !== false).map((p) => ({ id: p.id, name: p.name }))]
    const saved = setting(settings, item.key)
    return list.some((o) => String(o.id) === String(saved)) ? list : [...list, { id: saved, name: `${saved} (not found on this computer)` }]
  }

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Jump to the icon cards when opened from File icon theme or Product icon theme
  useEffect(() => {
    if (!initialTab || initialTab === 'color') return
    const id = initialTab === 'fileIcons' ? 'setting-fileIconTheme' : 'setting-productIconTheme'
    setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), 50)
  }, [initialTab])

  const storeValue = { theme, fileIconTheme, productIconTheme }
  const valueOf = (item) => (item.store ? storeValue[item.key] : setting(settings, item.key))
  const isChanged = (item) => !item.store && item.type !== 'ai' && item.type !== 'action' && settings?.[item.key] !== undefined && settings[item.key] !== SETTING_DEFAULTS[item.key]
  const change = (item, value) => {
    if (item.key === 'theme') return useStore.getState().setTheme(value)
    if (item.key === 'fileIconTheme') return useStore.getState().setFileIconTheme(value)
    if (item.key === 'productIconTheme') return useStore.getState().setProductIconTheme(value)
    setSetting(item.key, value)
  }
  const resetOne = (item) => setSetting(item.key, SETTING_DEFAULTS[item.key])
  const resetAll = () => {
    for (const key of Object.keys(SETTING_DEFAULTS)) setSetting(key, SETTING_DEFAULTS[key])
    setConfirmReset(false)
  }
  const runAction = (action) => {
    if (action === 'present') return runCommand('present')
    onClose()
    if (action === 'shortcuts') useStore.getState().setKeybindingsOpen(true)
    if (action === 'snippets') runCommand('snippets')
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (q) return SETTINGS.filter((s) => `${s.label} ${s.help}`.toLowerCase().includes(q))
    return SETTINGS.filter((s) => s.cat.includes(category))
  }, [query, category])

  const changedCount = SETTINGS.filter(isChanged).length
  const title = query.trim() ? `Results for "${query.trim()}"` : CATEGORIES.find((c) => c.id === category)?.name

  const control = (item) => {
    const value = valueOf(item)
    switch (item.type) {
      case 'toggle':
        return <Toggle checked={Boolean(value)} onChange={(v) => change(item, v)} label={item.label} />
      case 'number':
        return (
          <input
            type="number"
            aria-label={item.label}
            value={value}
            min={item.min}
            max={item.max}
            step={item.step || 1}
            onChange={(e) => {
              const n = Number(e.target.value)
              if (e.target.value === '' || Number.isNaN(n)) return
              change(item, Math.min(item.max ?? n, Math.max(item.min ?? n, n)))
            }}
            className={`${field} w-28`}
          />
        )
      case 'select':
        return (
          <select
            aria-label={item.label}
            value={String(value)}
            onChange={(e) => change(item, item.number ? Number(e.target.value) : e.target.value)}
            className={`${field} w-full max-w-sm cursor-pointer`}
          >
            {optionsOf(item).map((o) => <option key={o.id} value={String(o.id)}>{o.name}</option>)}
          </select>
        )
      case 'themes':
        return (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-3">
            {THEME_OPTIONS.map((t) => (
              <Card key={t.id} selected={value === t.id} onClick={() => change(item, t.id)} label={t.name}>
                <span className="flex h-12 overflow-hidden rounded-lg border-2 border-aeres-ink" aria-hidden="true">
                  <span className="w-1/4" style={{ background: t.colors[1] }} />
                  <span className="flex flex-1 flex-col justify-center gap-1 px-2" style={{ background: t.colors[0] }}>
                    <span className="h-1.5 w-3/4 rounded-full" style={{ background: t.colors[3], opacity: 0.85 }} />
                    <span className="h-1.5 w-1/2 rounded-full" style={{ background: t.colors[2] }} />
                  </span>
                </span>
                <span className="text-[13px] font-bold leading-tight">{t.name}</span>
                <span className="text-[12px] font-medium leading-tight opacity-80">{t.hint}</span>
              </Card>
            ))}
          </div>
        )
      case 'fileIcons':
        return (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-3">
            {FILE_ICON_THEMES.map((t) => (
              <Card key={t.id} selected={fileIconThemeId(value) === t.id} onClick={() => change(item, t.id)} label={t.name}>
                <span className="flex flex-col gap-1 rounded-lg border-2 border-aeres-ink bg-aeres-bg p-2 text-aeres-text" aria-hidden="true">
                  {SAMPLE_FILES.slice(0, 3).map((f) => (
                    <span key={f} className="flex items-center gap-1.5 text-[12px] font-medium">{getFileIcon(f, theme, t.id)}{f}</span>
                  ))}
                </span>
                <span className="text-[13px] font-bold leading-tight">{t.name}</span>
                <span className="text-[12px] font-medium leading-tight opacity-80">{t.hint}</span>
              </Card>
            ))}
          </div>
        )
      case 'productIcons':
        return (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-3">
            {PRODUCT_ICON_THEMES.map((t) => (
              <Card key={t.id} selected={productIconThemeId(value) === t.id} onClick={() => change(item, t.id)} label={t.name}>
                <span className="flex h-12 items-center justify-around rounded-lg border-2 border-aeres-ink bg-aeres-bg px-1 text-aeres-text" aria-hidden="true">
                  {t.id === 'labels'
                    ? <span className="text-[12px] font-bold">Files · Search · Git</span>
                    : ['files', 'search', 'git', 'agent'].map((n) => <ProductIcon key={n} name={n} theme={t.id} size={20} />)}
                </span>
                <span className="text-[13px] font-bold leading-tight">{t.name}</span>
                <span className="text-[12px] font-medium leading-tight opacity-80">{t.hint}</span>
              </Card>
            ))}
          </div>
        )
      case 'action':
        return <button type="button" onClick={() => runAction(item.action)} className="aeres-btn-quiet">{item.button}</button>
      case 'ai':
        return <AiSettings />
      default:
        return null
    }
  }

  const wide = (item) => ['themes', 'fileIcons', 'productIcons', 'ai'].includes(item.type)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="aeres-ink-card flex h-[min(720px,100%)] w-[min(1040px,100%)] flex-col overflow-hidden bg-aeres-surface"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header strip: title, search, close */}
        <div className="aeres-strip h-14 gap-4 px-4">
          <h2 id="settings-title" className="aeres-panel-title text-[17px]">Settings</h2>
          <input
            type="search"
            autoFocus
            aria-label="Search settings"
            placeholder="Search settings, for example font or save"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${field} min-w-0 max-w-md flex-1`}
          />
          <span className="flex-1" />
          <button type="button" aria-label="Close settings" title="Close (Esc)" onClick={onClose} className="aeres-sticker h-8 w-8 p-0">
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" /></svg>
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* Categories */}
          <nav aria-label="Setting groups" className="flex w-[210px] shrink-0 flex-col gap-1 overflow-y-auto border-r-2 border-aeres-ink p-2">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-current={category === c.id && !query ? 'page' : undefined}
                onClick={() => { setCategory(c.id); setQuery('') }}
                className={`aeres-dock-btn rounded-xl px-3 py-2 text-left text-[13px] font-semibold ${category === c.id && !query ? 'is-active' : ''}`}
              >
                {c.name}
              </button>
            ))}
          </nav>

          {/* Settings */}
          <div className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
            <h3 className="font-display mb-4 text-[20px] font-bold text-aeres-text">{title}</h3>
            {category === 'profile' && !query ? (
              <ProfileUsage />
            ) : shown.length === 0 ? (
              <p className="text-[13px] text-aeres-muted">No setting matches. Try another word, like font, save, tab or terminal.</p>
            ) : (
              <div className="flex max-w-3xl flex-col">
                {shown.map((item) => (
                  <div key={item.key} id={`setting-${item.key}`} className={`border-b-2 border-dashed border-aeres-border py-4 last:border-b-0 ${wide(item) ? '' : 'flex flex-wrap items-center justify-between gap-x-6 gap-y-2'}`}>
                    <div className={wide(item) ? 'mb-3' : 'min-w-[240px] flex-1'}>
                      <div className="flex items-center gap-2">
                        <span className="text-[14px] font-bold text-aeres-text">{item.label}</span>
                        {isChanged(item) && (
                          <>
                            <span className="h-2 w-2 rounded-full bg-aeres-pink" title="Changed from the default" aria-hidden="true" />
                            <button type="button" onClick={() => resetOne(item)} className="text-[12px] font-semibold text-aeres-accent underline underline-offset-2">
                              Reset
                            </button>
                          </>
                        )}
                      </div>
                      <p className="mt-0.5 text-[13px] leading-relaxed text-aeres-muted">{item.help}</p>
                    </div>
                    {control(item)}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t-2 border-aeres-ink px-4 py-3 text-[13px] text-aeres-muted">
          <span>Changes are saved at once. {changedCount > 0 && `${changedCount} changed from the default.`}</span>
          <div className="flex items-center gap-2">
            {confirmReset ? (
              <>
                <span className="font-semibold text-aeres-text">Reset every setting to the default?</span>
                <button type="button" onClick={resetAll} className="aeres-btn-quiet">Yes, reset all</button>
                <button type="button" onClick={() => setConfirmReset(false)} className="aeres-btn-quiet">Keep them</button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmReset(true)} disabled={changedCount === 0} className="aeres-btn-quiet disabled:opacity-50">Reset all</button>
            )}
            <button type="button" onClick={onClose} className="btn-aeres bg-aeres-violet min-h-[34px] px-6">Done</button>
          </div>
        </div>
      </div>
    </div>
  )
}
