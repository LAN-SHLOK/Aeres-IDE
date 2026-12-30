import { useRef, useState } from 'react'

/**
 * Drag handle for a side panel.
 * - Starts from the width on screen, so the first pixel of movement already resizes.
 * - Pointer capture keeps the drag going over the editor and over iframes (web preview).
 * - Dragging well past the smallest width and letting go closes the panel (when onCollapse is given).
 * - Keyboard: arrows resize, Home and End jump to the smallest and largest width.
 *   Double click puts back the default width.
 */
export default function ResizeHandle({ edge, width, min, max, defaultWidth, onResize, onCollapse, label }) {
  const drag = useRef(null)
  const [closing, setClosing] = useState(false)
  const clamp = (w) => Math.round(Math.max(min, Math.min(max, w)))
  // A handle on the left edge of a panel (the chat) grows the panel when moved left
  const direction = edge === 'left' ? -1 : 1

  const onPointerDown = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, width }
    document.body.classList.add('aeres-resizing')
  }
  const onPointerMove = (e) => {
    if (!drag.current) return
    const raw = drag.current.width + direction * (e.clientX - drag.current.x)
    const shouldClose = Boolean(onCollapse) && raw < min - 80
    setClosing(shouldClose)
    onResize(clamp(raw))
  }
  const finish = (e) => {
    if (!drag.current) return
    drag.current = null
    document.body.classList.remove('aeres-resizing')
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (closing) onCollapse()
    setClosing(false)
  }
  const onKeyDown = (e) => {
    const step = e.shiftKey ? 64 : 16
    const keys = {
      ArrowLeft: width - direction * step,
      ArrowRight: width + direction * step,
      Home: min,
      End: max,
    }
    if (!(e.key in keys)) return
    e.preventDefault()
    onResize(clamp(keys[e.key]))
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={`${label}. Drag, or use the arrow keys. Double click for the default width.${onCollapse ? ' Drag far to close.' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={onKeyDown}
      onDoubleClick={() => defaultWidth && onResize(clamp(defaultWidth))}
      className={`aeres-resize-handle group absolute top-0 z-40 h-full w-2 cursor-col-resize touch-none outline-none ${edge === 'left' ? 'left-0' : 'right-0'}`}
    >
      <span
        aria-hidden="true"
        className={`absolute top-0 h-full w-[3px] transition-colors group-hover:bg-aeres-accent group-focus-visible:bg-aeres-accent group-active:bg-aeres-accent ${edge === 'left' ? 'left-0' : 'right-0'} ${closing ? 'bg-red-500' : ''}`}
      />
      {closing && (
        <span className="pointer-events-none absolute top-1/2 whitespace-nowrap rounded-md border-2 border-black bg-white px-2 py-0.5 text-[12px] font-semibold text-black" style={edge === 'left' ? { left: 10 } : { right: 10 }}>
          Let go to close
        </span>
      )}
    </div>
  )
}
