import { AlertTriangle } from 'lucide-react'

const button = 'rounded border border-amber-500/30 px-1.5 py-0.5 text-[12px] text-amber-200 hover:bg-amber-500/20 transition'

/** Files that Git could not merge by itself. */
export default function MergeConflict({ files, merging, onOpen, onResolve, onAbort }) {
  if (!files.length && !merging) return null
  return (
    <div className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
      <div className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle size={13} />
        <span className="flex-1">{files.length ? `Merge conflicts (${files.length})` : 'All conflicts are resolved'}</span>
        {merging && <button type="button" className={button} onClick={onAbort}>Cancel merge</button>}
      </div>
      <p className="my-1.5 text-[12px] opacity-80">
        {files.length
          ? 'Open a file and choose what to keep above each conflict, or keep one whole version here.'
          : 'Write a message and commit to finish the merge.'}
      </p>
      {files.map((f) => (
        <div key={f.path} className="border-t border-amber-500/20 py-1.5">
          <button type="button" className="block w-full truncate text-left hover:underline" title={f.path} onClick={() => onOpen(f.path)}>{f.path}</button>
          <div className="mt-1 flex flex-wrap gap-1">
            <button type="button" className={button} title="Your version of the whole file" onClick={() => onResolve(f.path, 'ours')}>Keep current</button>
            <button type="button" className={button} title="The other version of the whole file" onClick={() => onResolve(f.path, 'theirs')}>Keep incoming</button>
            <button type="button" className={button} title="You have solved the conflicts in the editor" onClick={() => onResolve(f.path, 'done')}>Mark as resolved</button>
          </div>
        </div>
      ))}
    </div>
  )
}
