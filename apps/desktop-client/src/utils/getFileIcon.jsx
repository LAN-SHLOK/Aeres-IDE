import { Lock, Settings, Key, Info } from 'lucide-react'

/**
 * Professional File Icon Utility for Aeres IDE
 * Provides SVG icons and colors for various file types and themes.
 */

const FILE_ICON_MAP = {
  // Languages
  js: { color: '#f7df1e', label: 'JS', devicon: 'javascript/javascript-original.svg' },
  jsx: { color: '#61dafb', label: 'JSX', devicon: 'react/react-original.svg' },
  ts: { color: '#3178c6', label: 'TS', devicon: 'typescript/typescript-original.svg' },
  tsx: { color: '#3178c6', label: 'TSX', devicon: 'react/react-original.svg' },
  html: { color: '#e34c26', label: 'HTML', devicon: 'html5/html5-original.svg' },
  css: { color: '#264de4', label: 'CSS', devicon: 'css3/css3-original.svg' },
  scss: { color: '#cd6799', label: 'SCSS', devicon: 'sass/sass-original.svg' },
  less: { color: '#1d365d', label: 'LESS', devicon: 'less/less-plain-wordmark.svg' },
  py: { color: '#3776ab', label: 'PY', devicon: 'python/python-original.svg' },
  go: { color: '#00add8', label: 'GO', devicon: 'go/go-original.svg' },
  rs: { color: '#dea584', label: 'RS', devicon: 'rust/rust-original.svg' },
  java: { color: '#b07219', label: 'JAVA', devicon: 'java/java-original.svg' },
  cpp: { color: '#f34b7d', label: 'C++', devicon: 'cplusplus/cplusplus-original.svg' },
  c: { color: '#555555', label: 'C', devicon: 'c/c-original.svg' },
  cs: { color: '#178600', label: 'C#', devicon: 'csharp/csharp-original.svg' },
  php: { color: '#4f5d95', label: 'PHP', devicon: 'php/php-original.svg' },
  rb: { color: '#701516', label: 'RB', devicon: 'ruby/ruby-original.svg' },
  sql: { color: '#e38c00', label: 'SQL', devicon: 'mysql/mysql-original.svg' },
  sh: { color: '#89e051', label: 'SH', devicon: 'bash/bash-original.svg' },
  bash: { color: '#89e051', label: 'SH', devicon: 'bash/bash-original.svg' },
  yml: { color: '#cb171e', label: 'YML', devicon: 'yaml/yaml-original.svg' },
  yaml: { color: '#cb171e', label: 'YML', devicon: 'yaml/yaml-original.svg' },
  json: { color: '#fbb117', label: 'JSON' }, // No dedicated json devicon that looks good in tree, fallback to custom
  md: { color: '#083fa1', label: 'MD', devicon: 'markdown/markdown-original.svg' },
  mdx: { color: '#fcb32c', label: 'MDX', devicon: 'markdown/markdown-original.svg' },
  vue: { color: '#41b883', label: 'VUE', devicon: 'vuejs/vuejs-original.svg' },
  svelte: { color: '#ff3e00', label: 'SVELTE', devicon: 'svelte/svelte-original.svg' },
  dart: { color: '#00d2b8', label: 'DART', devicon: 'dart/dart-original.svg' },
  swift: { color: '#ffac45', label: 'SWIFT', devicon: 'swift/swift-original.svg' },
  kt: { color: '#f18e33', label: 'KT', devicon: 'kotlin/kotlin-original.svg' },
  
  // Special naming
  dockerfile: { color: '#384d54', label: 'DOCKER', devicon: 'docker/docker-original.svg' },
  makefile: { color: '#427819', label: 'MAKE' },
}

export const FILE_ICON_THEMES = [
  { id: 'material-icons', name: 'Colourful logos', hint: 'The real logo of each language' },
  { id: 'stickers', name: 'Cutie stickers', hint: 'Pastel stickers with a short name' },
  { id: 'letters', name: 'Letter badges', hint: 'A page in the language colour with its letters' },
  { id: 'minimal', name: 'Simple outline', hint: 'One plain page icon for every file' },
  { id: 'mono', name: 'Monochrome letters', hint: 'Short names in the text colour, no colours' },
  { id: 'none', name: 'None', hint: 'No file icons' },
]
const MOVED = { 'vs-standard': 'letters' }
export function fileIconThemeId(id) {
  const real = MOVED[id] || id
  return FILE_ICON_THEMES.some((t) => t.id === real) ? real : 'material-icons'
}

const SPECIAL_LABELS = { 'package.json': 'NPM', 'package-lock.json': 'LOCK', '.gitignore': 'GIT', 'readme.md': 'READ', '.env': 'ENV' }

function labelFor(name, ext, spec) {
  if (SPECIAL_LABELS[name]) return SPECIAL_LABELS[name]
  if (name.startsWith('.env')) return 'ENV'
  if (spec) return spec.label
  return (ext && ext !== name ? ext : 'TXT').slice(0, 3).toUpperCase()
}

const outline = (opacity) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" style={{ opacity }} aria-hidden="true">
    <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/>
    <polyline points="14 2 14 8 20 8"/>
  </svg>
)

// A page in the language colour with up to three letters
function letterBadge(spec, label) {
  const color = spec?.color || '#8a8a8a'
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" className="shrink-0" aria-hidden="true">
      <path d="M14.5 2H6C4.9 2 4 2.9 4 4V20C4 21.1 4.9 22 6 22H18C19.1 22 20 21.1 20 20V7.5L14.5 2Z" fill={color} fillOpacity="0.15" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M14 2V8H20" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      <text x="12" y="16" fontSize="5" fontWeight="800" fontFamily="sans-serif" fill={color} textAnchor="middle" dominantBaseline="middle">{label.substring(0, 3)}</text>
    </svg>
  )
}

// Pastel sticker: the language colour mixed with white, an ink edge and dark letters
function sticker(spec, label) {
  const color = spec?.color || '#c4b5fd'
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-[15px] min-w-[22px] shrink-0 items-center justify-center rounded-[5px] px-[3px] text-[8.5px] font-black leading-none text-black"
      style={{ background: `color-mix(in srgb, ${color} 45%, white)`, border: '1.5px solid var(--aeres-ink, #000)', fontFamily: "'Fredoka', sans-serif" }}
    >
      {label.substring(0, 3)}
    </span>
  )
}

export function getFileIcon(filename, theme, iconTheme = 'material-icons') {
  if (!filename) return null;
  const ext = filename.split('.').pop().toLowerCase()
  const name = filename.toLowerCase()
  const set = fileIconThemeId(iconTheme)
  const spec = FILE_ICON_MAP[ext] || FILE_ICON_MAP[name]
  const label = labelFor(name, ext, spec)

  if (set === 'none') return null
  if (set === 'minimal') return outline(0.7)
  if (set === 'letters') return letterBadge(spec, label)
  if (set === 'stickers') return sticker(spec, label)
  if (set === 'mono') {
    return <span aria-hidden="true" className="inline-block w-[22px] shrink-0 text-center text-[9px] font-black leading-none opacity-80">{label.substring(0, 3)}</span>
  }

  // Colourful logos
  if (name === 'package.json') return <img src="./file-icons/npm-original-wordmark.svg" className="w-3.5 h-3.5 shrink-0" alt="" />
  if (name === 'package-lock.json') return <span className="text-[13px] shrink-0" title="Lock"><Lock size={12} /></span>
  if (name === '.gitignore') return <img src="./file-icons/git-original.svg" className="w-3.5 h-3.5 shrink-0" alt="" />
  if (name === 'readme.md') return <span className="text-[13px] shrink-0 text-blue-400" title="Readme"><Info size={12} /></span>
  if (name.includes('config')) return <span className="text-[13px] shrink-0" title="Config"><Settings size={12} /></span>
  if (name.includes('.env')) return <span className="text-[13px] shrink-0 text-yellow-500" title="Env"><Key size={12} /></span>

  if (!spec) return outline(0.4)

  if (spec.devicon) {
    return (
      <img
        src={`./file-icons/${spec.devicon.split('/').pop()}`}
        className="w-3.5 h-3.5 shrink-0"
        alt=""
        onError={(e) => {
          // Hide a missing icon
          e.currentTarget.style.display = 'none'
        }}
      />
    )
  }
  return letterBadge(spec, label)
}
