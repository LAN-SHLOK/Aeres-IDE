import { useStore } from '../store.js'

// Sticker avatars: pastel circle, black ink outline, drawn in a 40 by 40 box.
// Each profile (signed-in email) keeps its own choice, saved on this computer.
const INK = '#1a1a1a'
const line = { stroke: INK, strokeWidth: 1.6, strokeLinejoin: 'round', strokeLinecap: 'round' }

const eyes = (y = 22, gap = 4, r = 1.5) => (
  <>
    <circle cx={20 - gap} cy={y} r={r} fill={INK} />
    <circle cx={20 + gap} cy={y} r={r} fill={INK} />
  </>
)
const blush = (y = 25.5, gap = 7) => (
  <>
    <ellipse cx={20 - gap} cy={y} rx="2" ry="1.2" fill="#ff8fb8" opacity="0.8" />
    <ellipse cx={20 + gap} cy={y} rx="2" ry="1.2" fill="#ff8fb8" opacity="0.8" />
  </>
)
const smile = (y = 26, w = 2.5) => <path d={`M${20 - w} ${y} Q20 ${y + 2.4} ${20 + w} ${y}`} fill="none" {...line} />

export const AVATARS = [
  { id: 'letter', label: 'First letter', bg: '#ff9fcf' },
  {
    id: 'cat', label: 'Cat', bg: '#ffd6ec',
    draw: () => (
      <>
        <path d="M10.5 19 L12 8 L19 13.5 Z M29.5 19 L28 8 L21 13.5 Z" fill="#fff3e0" {...line} />
        <circle cx="20" cy="23" r="11" fill="#fff3e0" {...line} />
        {eyes(22)}
        <path d="M19 25 h2 l-1 1.2 Z" fill={INK} />
        <path d="M8 24 h5 M8 27 l5 -1 M32 24 h-5 M32 27 l-5 -1" {...line} strokeWidth="1" />
        {blush(27, 6.5)}
      </>
    ),
  },
  {
    id: 'bunny', label: 'Bunny', bg: '#e4dcff',
    draw: () => (
      <>
        <ellipse cx="15" cy="10" rx="3.2" ry="8" fill="#ffffff" {...line} />
        <ellipse cx="25" cy="10" rx="3.2" ry="8" fill="#ffffff" {...line} />
        <ellipse cx="15" cy="10.5" rx="1.3" ry="5" fill="#ffc2dc" />
        <ellipse cx="25" cy="10.5" rx="1.3" ry="5" fill="#ffc2dc" />
        <circle cx="20" cy="25" r="10.5" fill="#ffffff" {...line} />
        {eyes(24)}
        {smile(27.5, 2)}
        {blush(28, 6.5)}
      </>
    ),
  },
  {
    id: 'bear', label: 'Bear', bg: '#ffe7b8',
    draw: () => (
      <>
        <circle cx="11.5" cy="14" r="4.2" fill="#d9a77a" {...line} />
        <circle cx="28.5" cy="14" r="4.2" fill="#d9a77a" {...line} />
        <circle cx="20" cy="23" r="11" fill="#d9a77a" {...line} />
        <ellipse cx="20" cy="27" rx="5" ry="3.6" fill="#f3d6b8" {...line} />
        {eyes(21)}
        <ellipse cx="20" cy="25.8" rx="1.6" ry="1.1" fill={INK} />
      </>
    ),
  },
  {
    id: 'frog', label: 'Frog', bg: '#d6f5d0',
    draw: () => (
      <>
        <circle cx="13.5" cy="15" r="5" fill="#8fdc8a" {...line} />
        <circle cx="26.5" cy="15" r="5" fill="#8fdc8a" {...line} />
        <ellipse cx="20" cy="25" rx="13" ry="9" fill="#8fdc8a" {...line} />
        <circle cx="13.5" cy="15" r="2.2" fill="#ffffff" />
        <circle cx="26.5" cy="15" r="2.2" fill="#ffffff" />
        <circle cx="13.5" cy="15.3" r="1.2" fill={INK} />
        <circle cx="26.5" cy="15.3" r="1.2" fill={INK} />
        <path d="M13 26 Q20 31 27 26" fill="none" {...line} />
        {blush(25, 9)}
      </>
    ),
  },
  {
    id: 'fox', label: 'Fox', bg: '#ffe0cc',
    draw: () => (
      <>
        <path d="M9 9 L14 17 L10 19 Z M31 9 L26 17 L30 19 Z" fill="#ff9f5a" {...line} />
        <path d="M8 18 Q20 10 32 18 Q29 30 20 34 Q11 30 8 18 Z" fill="#ff9f5a" {...line} />
        <path d="M11 22 Q16 23 20 30 Q24 23 29 22 Q27 30 20 34 Q13 30 11 22 Z" fill="#ffffff" />
        {eyes(21, 5)}
        <ellipse cx="20" cy="30" rx="1.6" ry="1.1" fill={INK} />
      </>
    ),
  },
  {
    id: 'panda', label: 'Panda', bg: '#dff3ff',
    draw: () => (
      <>
        <circle cx="11.5" cy="13.5" r="4" fill={INK} />
        <circle cx="28.5" cy="13.5" r="4" fill={INK} />
        <circle cx="20" cy="23" r="11" fill="#ffffff" {...line} />
        <ellipse cx="15.5" cy="22" rx="3" ry="3.6" fill={INK} transform="rotate(-20 15.5 22)" />
        <ellipse cx="24.5" cy="22" rx="3" ry="3.6" fill={INK} transform="rotate(20 24.5 22)" />
        <circle cx="16" cy="21.5" r="1" fill="#ffffff" />
        <circle cx="24" cy="21.5" r="1" fill="#ffffff" />
        <ellipse cx="20" cy="26.5" rx="1.5" ry="1" fill={INK} />
        {smile(28.2, 1.8)}
      </>
    ),
  },
  {
    id: 'chick', label: 'Chick', bg: '#fff4b8',
    draw: () => (
      <>
        <path d="M18 10 Q20 6 21 10 Q23 7 23 11" fill="none" {...line} />
        <circle cx="20" cy="23" r="11.5" fill="#ffd84d" {...line} />
        {eyes(21, 4.5)}
        <path d="M17 24.5 L23 24.5 L20 28 Z" fill="#ff9f40" {...line} strokeWidth="1.2" />
        {blush(26, 8)}
      </>
    ),
  },
  {
    id: 'robot', label: 'Robot', bg: '#d6e8ff',
    draw: () => (
      <>
        <path d="M20 12 V7" {...line} />
        <circle cx="20" cy="6.5" r="2" fill="#ff6fae" {...line} />
        <rect x="9" y="12" width="22" height="19" rx="5" fill="#b8d8ff" {...line} />
        <rect x="13" y="17" width="5" height="5" rx="1.2" fill="#ffffff" {...line} />
        <rect x="22" y="17" width="5" height="5" rx="1.2" fill="#ffffff" {...line} />
        <circle cx="15.5" cy="19.5" r="1" fill={INK} />
        <circle cx="24.5" cy="19.5" r="1" fill={INK} />
        <path d="M15 26.5 h10 M17.5 25 v3 M20 25 v3 M22.5 25 v3" {...line} strokeWidth="1.2" />
        <path d="M9 21 H7 M31 21 H33" {...line} />
      </>
    ),
  },
  {
    id: 'ghost', label: 'Ghost', bg: '#efe6ff',
    draw: () => (
      <>
        <path d="M9 32 V20 a11 11 0 0 1 22 0 V32 l-3.6 -2.4 -3.7 2.4 -3.7 -2.4 -3.7 2.4 -3.7 -2.4 Z" fill="#ffffff" {...line} />
        <ellipse cx="16" cy="20" rx="1.6" ry="2.2" fill={INK} />
        <ellipse cx="24" cy="20" rx="1.6" ry="2.2" fill={INK} />
        <ellipse cx="20" cy="25" rx="1.6" ry="1.4" fill={INK} />
        {blush(23.5, 7.5)}
      </>
    ),
  },
  {
    id: 'octopus', label: 'Octopus', bg: '#ffe0f0',
    draw: () => (
      <>
        <path d="M9 22 a11 11 0 0 1 22 0 V26 q0 3 -2.5 3 q-1.2 -2.5 -2.5 0 q-1.5 3 -3 0 q-1 -2.5 -3 0 q-1.5 3 -3 0 q-1.3 -2.5 -2.5 0 Q9 29 9 26 Z" fill="#c9b3ff" {...line} />
        {eyes(20, 4.5, 1.6)}
        {smile(23.5, 2)}
        {blush(23, 8)}
      </>
    ),
  },
  {
    id: 'penguin', label: 'Penguin', bg: '#d9f2f7',
    draw: () => (
      <>
        <ellipse cx="20" cy="22" rx="12" ry="12.5" fill="#2b2b3a" {...line} />
        <path d="M20 14 Q11 14 11.5 23 Q12 31 20 32 Q28 31 28.5 23 Q29 14 20 14 Z" fill="#ffffff" />
        {eyes(21, 4)}
        <path d="M17.5 24 L22.5 24 L20 27 Z" fill="#ff9f40" {...line} strokeWidth="1.2" />
        {blush(26, 7)}
      </>
    ),
  },
  {
    id: 'cube', label: 'Aeres cube', bg: '#e4dcff',
    draw: () => (
      <>
        <path d="M20 7 L32 13.5 V26.5 L20 33 L8 26.5 V13.5 Z" fill="#c9b3ff" {...line} />
        <path d="M8 13.5 L20 20 L32 13.5 M20 20 V33" fill="none" {...line} />
        <path d="M8 13.5 L20 20 V33 L8 26.5 Z" fill="#a98bff" opacity="0.6" />
        <path d="M13 12 L18 9.5" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" />
      </>
    ),
  },
]

const BY_ID = Object.fromEntries(AVATARS.map((a) => [a.id, a]))

/** The avatar id saved for a profile, or 'letter'. */
export function avatarFor(profileAvatars, email) {
  const id = profileAvatars?.[email || 'local']
  return BY_ID[id] ? id : 'letter'
}

/** One avatar drawing. Pass id to draw a given one (the picker), or let it read the profile's choice. */
export function Avatar({ email, id, size = 28, className = '' }) {
  const profileAvatars = useStore((s) => s.profileAvatars)
  const avatar = BY_ID[id || avatarFor(profileAvatars, email)]
  const box = { width: size, height: size }
  if (!avatar.draw) {
    return (
      <span
        aria-hidden="true"
        style={{ ...box, fontSize: Math.round(size * 0.45), background: avatar.bg }}
        className={`inline-flex shrink-0 items-center justify-center rounded-full border-2 border-aeres-ink font-bold text-black ${className}`}
      >
        {(email || 'U')[0].toUpperCase()}
      </span>
    )
  }
  return (
    <svg viewBox="0 0 40 40" style={box} aria-hidden="true" className={`shrink-0 rounded-full border-2 border-aeres-ink ${className}`}>
      <circle cx="20" cy="20" r="20" fill={avatar.bg} />
      {avatar.draw()}
    </svg>
  )
}
