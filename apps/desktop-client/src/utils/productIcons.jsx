import { useStore } from '../store.js'

/**
 * Product icons: the icons of the tools (left dock, More tools menu).
 * The chosen set (Settings, Themes, Product icons) changes how every tool icon is drawn.
 */

export const PRODUCT_ICON_THEMES = [
  { id: 'default', name: 'Aeres outline', hint: 'Thin lines, the standard look' },
  { id: 'chunky', name: 'Sticker bold', hint: 'Thick round lines, easy to see on a projector' },
  { id: 'duotone', name: 'Candy duotone', hint: 'Soft filled shapes with an outline' },
  { id: 'pixel', name: 'Retro pixel', hint: 'Little pixel-art icons' },
  { id: 'labels', name: 'Words only', hint: 'No icons, bigger names' },
]

// Older saved choices that no longer exist
const MOVED = { fluent: 'duotone', codicons: 'default' }
export function productIconThemeId(id) {
  const real = MOVED[id] || id
  return PRODUCT_ICON_THEMES.some((t) => t.id === real) ? real : 'default'
}

// Line drawings on a 24 x 24 grid
const SHAPES = {
  files: <><rect x="3" y="3" width="18" height="18" rx="2" /><line x1="9" y1="3" x2="9" y2="21" /></>,
  search: <><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></>,
  git: <><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><line x1="6" y1="9" x2="6" y2="21" /></>,
  debug: <><path d="M12 20c-3.31 0-6-2.69-6-6v-1h4v1c0 1.1.9 2 2 2s2-.9 2-2v-1h4v1c0 3.31-2.69 6-6 6Z" /><path d="M12 15V8" /></>,
  extensions: <><path d="m21 16-4-4 4-4" /><path d="M11 7 7 11l4 4" /><path d="m5 16-4-4 4-4" /></>,
  testing: <><path d="M10 2v7.5" /><path d="M14 2v7.5" /><path d="M8.5 13a4 4 0 1 1 7 0L22 20H2l6.5-7Z" /></>,
  contract: <><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" /><circle cx="12" cy="13" r="3" /></>,
  perf: <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />,
  radar: <><circle cx="12" cy="12" r="10" /><path d="m12 12 4 4" /><path d="m12 12-4-4" /><path d="m12 12 4-4" /><path d="m12 12-4 4" /></>,
  arch: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />,
  sunburst: <><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="9" strokeDasharray="4 4" /></>,
  preview: <><rect x="2" y="3" width="20" height="14" rx="2" /><line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" /></>,
  api: <><polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" /></>,
  more: <><rect x="3.5" y="3.5" width="7" height="7" rx="2" /><rect x="13.5" y="3.5" width="7" height="7" rx="2" /><rect x="3.5" y="13.5" width="7" height="7" rx="2" /><path d="M17 14v6M14 17h6" /></>,
  // The agent's mark: the glass cube with a face, as in the logo
  agent: <><path d="M12 2.8 20 7v10l-8 4.2L4 17V7z" /><path d="M4 7l8 4.2L20 7M12 11.2v10" /><circle cx="9.2" cy="14" r=".9" fill="currentColor" stroke="none" /><circle cx="7" cy="12.8" r=".9" fill="currentColor" stroke="none" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>,
}

// Pixel art on a 12 x 12 grid: '#' is a filled pixel
const PIXELS = {
  files: ['############', '#...#......#', '#...#......#', '#...#......#', '#...#......#', '#...#......#', '#...#......#', '#...#......#', '#...#......#', '#...#......#', '#...#......#', '############'],
  search: ['..####......', '.#....#.....', '#......#....', '#......#....', '#......#....', '#......#....', '.#....#.....', '..####.#....', '.......##...', '........##..', '.........##.', '..........##'],
  git: ['###.....###.', '###.....###.', '.#.......#..', '.#.......#..', '.#.......#..', '.#......#...', '.#....##....', '.#..##......', '.###........', '###.........', '###.........', '###.........'],
  debug: ['............', '..##........', '..####......', '..######....', '..########..', '..##########', '..##########', '..########..', '..######....', '..####......', '..##........', '............'],
  testing: ['...######...', '....#..#....', '....#..#....', '....#..#....', '...#....#...', '..#......#..', '.#........#.', '#..######..#', '#.########.#', '#.########.#', '.##########.', '............'],
  extensions: ['#####.......', '#...#.......', '#...#.#####.', '#####.#...#.', '......#...#.', '......#####.', '#####.......', '#...#.#####.', '#...#.#...#.', '#####.#...#.', '......#####.', '............'],
  contract: ['............', '....####....', '############', '#..........#', '#...####...#', '#..#....#..#', '#..#....#..#', '#...####...#', '#..........#', '############', '............', '............'],
  perf: ['............', '....#.......', '....##......', '...#.#......', '...#.#...#..', '...#..#..#..', '####..#.#.##', '......#.#...', '.......#....', '............', '............', '............'],
  radar: ['...######...', '..#......#..', '.#..####..#.', '#..#....#..#', '#..#.##.#..#', '#..#.##.#..#', '#..#....#..#', '.#..####..#.', '..#......#..', '...######...', '............', '............'],
  arch: ['.##########.', '.#........#.', '.#........#.', '.#...##...#.', '.#..####..#.', '.#...##...#.', '..#......#..', '..#......#..', '...#....#...', '....#..#....', '.....##.....', '............'],
  sunburst: ['....####....', '..##....##..', '.#........#.', '.#...##...#.', '#...####...#', '#...####...#', '.#...##...#.', '.#........#.', '..##....##..', '....####....', '............', '............'],
  preview: ['############', '#..........#', '#..........#', '#..........#', '#..........#', '#..........#', '############', '.....##.....', '.....##.....', '...######...', '............', '............'],
  api: ['............', '##..........', '.##.........', '..##........', '...##.......', '..##........', '.##.........', '##....######', '............', '............', '............', '............'],
  more: ['####..####..', '#..#..#..#..', '#..#..#..#..', '####..####..', '............', '####....#...', '#..#....#...', '#..#..#####.', '####....#...', '........#...', '............', '............'],
  agent: ['.....##.....', '...##..##...', '.##......##.', '#..##..##..#', '#....##....#', '#.#..#.....#', '#....#.....#', '#.#..#.....#', '.##..#...##.', '...###.##...', '.....##.....', '............'],
  settings: ['.....##.....', '..#.####.#..', '.##########.', '..###..###..', '####....####', '####....####', '..###..###..', '.##########.', '..#.####.#..', '.....##.....', '............', '............'],
}

function Pixel({ rows, size }) {
  return (
    <svg width={size} height={size} viewBox="-1 -1 14 14" fill="currentColor" shapeRendering="crispEdges" aria-hidden="true">
      {rows.flatMap((row, y) => [...row].map((c, x) => (c === '#' ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" /> : null)))}
    </svg>
  )
}

/** One tool icon, drawn in the chosen product icon set. Returns null in the Words only set. */
export function ProductIcon({ name, size = 20, theme: forced }) {
  const chosen = useStore((s) => s.productIconTheme)
  const theme = productIconThemeId(forced || chosen)
  if (theme === 'labels') return null
  if (theme === 'pixel' && PIXELS[name]) return <Pixel rows={PIXELS[name]} size={size} />
  const shape = SHAPES[name]
  if (!shape) return null
  const stroke = theme === 'chunky' ? 2.6 : theme === 'duotone' ? 2 : 1.6
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {theme === 'duotone' && <g fill="currentColor" fillOpacity="0.25" stroke="none">{shape}</g>}
      {shape}
    </svg>
  )
}
