import { DiffEditor } from '@monaco-editor/react'
import { useStore } from '../../store.js'

/** Shows the differences between two files. Nothing can be edited here. */
export default function CompareView({ tab }) {
  const theme = useStore((s) => s.theme)
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center border-b border-aeres-border bg-aeres-surface px-3 text-xs text-aeres-muted">
        <span className="flex-1 truncate">{tab.compare.leftName}</span>
        <span className="flex-1 truncate">{tab.compare.rightName}</span>
      </div>
      <div className="min-h-0 flex-1">
        <DiffEditor
          key={tab.id}
          original={tab.compare.left}
          modified={tab.compare.right}
          language={tab.language}
          theme={theme.includes('light') || theme === 'cutie-paper' ? 'light' : 'vs-dark'}
          options={{ readOnly: true, automaticLayout: true, minimap: { enabled: false } }}
        />
      </div>
    </div>
  )
}
