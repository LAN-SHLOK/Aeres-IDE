import { useState } from 'react'
import { editorSelection, explainPrompt } from '../../utils/explain.js'
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { requestCloseTab } from '../../utils/fileActions.js'
import { useStore } from '../../store.js'
import { getFileIcon } from '../../utils/getFileIcon.jsx'

function SortableTab({ tab, isActive, onClose, onPin }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: tab.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 20 : 1,
  }

  const theme = useStore((s) => s.theme)
  const fileIconTheme = useStore((s) => s.fileIconTheme)

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      onClick={() => useStore.getState().openTab(tab)}
      aria-current={isActive ? 'page' : undefined}
      className={`aeres-tab group relative flex cursor-pointer items-center gap-2 px-3 text-[13px] ${isActive ? 'is-active' : ''} ${tab.isPinned ? 'min-w-[40px]' : ''}`}
    >
      
      {!tab.isPinned && (
        <div className="flex items-center gap-1.5 py-2.5 min-w-0 flex-1">
          {getFileIcon(tab.name, theme, fileIconTheme)}
          <span className="truncate font-medium">{tab.name}</span>
        </div>
      )}
      
      {tab.isPinned && (
        <div className="flex items-center justify-center py-2.5">
           <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" className="text-aeres-violet"><path d="M21 10h-8V2l-7 12h5v8z"/></svg>
        </div>
      )}

      {tab.isDirty ? (
        <span className="h-2 w-2 shrink-0 rounded-full bg-orange-500" title="Unsaved Changes" />
      ) : null}

      {!tab.isPinned && (
        <button aria-label="Close tab" title="Close tab"
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onClose(tab.id)
          }}
          className={`ml-1 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded transition-all ${
            isActive ? 'text-aeres-text hover:bg-white/10' : 'text-transparent group-hover:text-aeres-muted hover:bg-white/5 hover:text-aeres-text'
          }`}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      )}
    </div>
  )
}


export default function EditorTabs() {
  const tabs = useStore((s) => s.tabs)
  const activeTabId = useStore((s) => s.activeTabId)
  const activeTab = tabs.find((t) => t.id === activeTabId)
  const pinTab = useStore((s) => s.pinTab)
  const showBlame = useStore((s) => s.showBlame)
  const showTemporal = useStore((s) => s.showTemporal)
  const activeSidebarTab = useStore((s) => s.activeSidebarTab)
  const setActiveSidebarTab = useStore((s) => s.setActiveSidebarTab)
  const terminalPanelOpen = useStore((s) => s.terminalPanelOpen)
  const rightPanelOpen = useStore((s) => s.rightPanelOpen)
  const theme = useStore((s) => s.theme)
  const fileIconTheme = useStore((s) => s.fileIconTheme)
  const [showDropdown, setShowDropdown] = useState(false)

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  )

  if (tabs.length === 0) return null

  // Sort tabs: pinned first
  const sortedTabs = [...tabs].sort((a, b) => Number(!!b.isPinned) - Number(!!a.isPinned))

  function handleDragEnd(event) {
    const { active, over } = event
    if (over && active.id !== over.id) {
      // Positions as shown on the screen, where pinned tabs come first
      const oldIndex = sortedTabs.findIndex((t) => t.id === active.id)
      const newIndex = sortedTabs.findIndex((t) => t.id === over.id)
      useStore.setState({ tabs: arrayMove(sortedTabs, oldIndex, newIndex) })
    }
  }

  return (
    <div className="aeres-tabbar flex h-10 shrink-0 items-stretch">
      <div className="flex-1 overflow-x-auto scrollbar-hide flex items-end gap-1 pl-1.5">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={sortedTabs.map((t) => t.id)}
            strategy={horizontalListSortingStrategy}
          >
            {sortedTabs.map((tab) => (
              <SortableTab
                key={tab.id}
                tab={tab}
                isActive={tab.id === activeTabId}
                onClose={requestCloseTab}
                onPin={pinTab}
              />
            ))}
          </SortableContext>
        </DndContext>
      </div>

      <div className="relative flex items-center px-1">
        <button
          onClick={() => useStore.getState().setShowTemporal(!showTemporal)}
          className={`flex h-7 w-7 items-center justify-center rounded hover:bg-white/5 transition-colors ${showTemporal ? 'text-amber-400' : 'text-slate-500 hover:text-white'}`}
          title="Toggle Temporal Code Lens (Ctrl+Alt+T)"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
        </button>

        <button
          onClick={() => useStore.getState().setShowBlame(!showBlame)}
          className={`flex h-7 w-7 items-center justify-center rounded hover:bg-white/5 transition-colors ${showBlame ? 'text-blue-400' : 'text-slate-500 hover:text-white'}`}
          title="Toggle Git Blame"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4z"/><path d="M12 14c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
        </button>

        <button
          onClick={() => setShowDropdown(!showDropdown)}
          className="flex h-7 w-7 items-center justify-center rounded hover:bg-white/5 text-aeres-muted hover:text-white transition"
          title="Show Opened Editors"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>
        </button>

        {activeTab && (
          <button
            type="button"
            onClick={() => useStore.getState().requestChat({ kind: 'chat', text: explainPrompt(activeTab, editorSelection()) })}
            title="Explain the selected code, or the whole file, in the chat"
            className="aeres-sticker mx-1 flex h-7 items-center gap-1.5 px-2.5 text-[12px]"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5M12 15.5h.01"/></svg>
            Explain
          </button>
        )}
        <div className="h-4 w-px bg-aeres-border mx-1" />

        <button
          onClick={() => {
            if (activeSidebarTab) {
              setActiveSidebarTab(null)
            } else {
              setActiveSidebarTab('files')
            }
          }}
          className={`flex h-7 w-7 items-center justify-center rounded hover:bg-white/5 transition-colors ${activeSidebarTab ? 'text-[#7C3AED]' : 'text-slate-500 hover:text-white'}`}
          title="Toggle Sidebar"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>
        </button>

        <button
          onClick={() => useStore.setState({ terminalPanelOpen: !terminalPanelOpen })}
          className={`flex h-7 w-7 items-center justify-center rounded hover:bg-white/5 transition-colors ${terminalPanelOpen ? 'text-[#7C3AED]' : 'text-slate-500 hover:text-white'}`}
          title="Toggle Bottom Panel"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 15h18"/></svg>
        </button>

        <button
          onClick={() => useStore.getState().toggleRightPanel()}
          className={`flex h-7 w-7 items-center justify-center rounded hover:bg-white/5 transition-colors ${rightPanelOpen ? 'text-[#7C3AED]' : 'text-slate-500 hover:text-white'}`}
          title="Toggle Right Panel"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/></svg>
        </button>

        {showDropdown && (
          <div className="absolute right-0 top-full z-[100] mt-1 w-64 rounded-md border border-aeres-border bg-aeres-surface py-1 shadow-2xl">
             <div className="px-3 py-1.5 text-[12px] font-bold text-aeres-muted border-b border-aeres-border mb-1">Opened Editors</div>
             <div className="max-h-60 overflow-y-auto">
                {tabs.map(t => (
                  <div
                    key={t.id}
                    onClick={() => {
                      useStore.getState().openTab(t)
                      setShowDropdown(false)
                    }}
                    className={`flex items-center gap-2 px-3 py-1.5 text-[12px] cursor-pointer hover:bg-aeres-violet hover:text-white transition-colors ${t.id === activeTabId ? 'text-aeres-accent font-semibold' : 'text-aeres-text'}`}
                  >
                    {getFileIcon(t.name, theme, fileIconTheme)}
                    <span className="truncate flex-1">{t.name}</span>
                    {t.isDirty && <div className="h-1.5 w-1.5 rounded-full bg-orange-500" />}
                  </div>
                ))}
             </div>
          </div>
        )}
      </div>
    </div>
  )
}
