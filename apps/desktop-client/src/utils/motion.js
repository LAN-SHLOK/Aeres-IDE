import { useEffect, useState } from 'react'
import { useStore } from '../store.js'

const query = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null)

/** True when the user asked for less motion: in Settings, or in the operating system */
export function useReducedMotion() {
  const fromSettings = useStore((s) => Boolean(s.editorSettings?.reduceMotion))
  const [fromSystem, setFromSystem] = useState(() => Boolean(query()?.matches))
  useEffect(() => {
    const q = query()
    if (!q) return
    const onChange = () => setFromSystem(q.matches)
    q.addEventListener?.('change', onChange)
    return () => q.removeEventListener?.('change', onChange)
  }, [])
  return fromSettings || fromSystem
}
