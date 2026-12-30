import { useEffect } from 'react'
import { useStore } from '../../store.js'

/** A short message that goes away by itself. Errors stay longer. */
export default function Toast() {
  const toast = useStore((s) => s.toast)
  const close = () => useStore.setState({ toast: null })

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(close, toast.type === 'error' ? 10000 : 4000)
    return () => clearTimeout(timer)
  }, [toast])

  if (!toast) return null
  return (
    <div
      role={toast.type === 'error' ? 'alert' : 'status'}
      className={`fixed bottom-10 right-4 z-[9500] flex max-w-md items-start gap-3 rounded-lg border bg-aeres-surface px-4 py-3 text-xs text-aeres-text shadow-2xl ${toast.type === 'error' ? 'border-red-500/60' : 'border-aeres-violet/60'}`}
    >
      <span className="whitespace-pre-wrap break-words">{toast.text}</span>
      <button onClick={close} aria-label="Close message" className="text-aeres-muted hover:text-aeres-text">×</button>
    </div>
  )
}
