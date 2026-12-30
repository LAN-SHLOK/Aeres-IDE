/** "Accept Current | Accept Incoming | Accept Both" links above every merge conflict in the editor. */

/** Line numbers (from 1) of each complete conflict. `base` exists only with git's diff3 style. */
export function findConflicts(lines) {
  const conflicts = []
  let open = null
  lines.forEach((text, i) => {
    const line = i + 1
    if (/^<{7}( |$)/.test(text)) open = { start: line }
    else if (open && /^\|{7}( |$)/.test(text) && !open.middle) open.base = line
    else if (open && /^={7}$/.test(text) && !open.middle) open.middle = line
    else if (open?.middle && /^>{7}( |$)/.test(text)) {
      conflicts.push({ ...open, end: line })
      open = null
    }
  })
  return conflicts
}

export function keptLines(lines, { start, base, middle, end }, side) {
  const current = lines.slice(start, (base || middle) - 1)
  const incoming = lines.slice(middle, end - 1)
  if (side === 'both') return [...current, ...incoming]
  return side === 'current' ? current : incoming
}

export function registerMergeConflicts(monaco) {
  const command = 'aeres.acceptConflict'
  return [
    monaco.editor.registerCommand(command, (_, uri, start, side) => {
      const model = monaco.editor.getModel(uri)
      const lines = model?.getValue().split(/\r?\n/)
      const conflict = lines && findConflicts(lines).find((c) => c.start === start)
      if (!conflict) return
      const kept = keptLines(lines, conflict, side)
      const last = conflict.end < lines.length
      model.pushEditOperations([], [{
        range: last
          ? new monaco.Range(start, 1, conflict.end + 1, 1)
          : new monaco.Range(start, 1, conflict.end, model.getLineMaxColumn(conflict.end)),
        text: kept.join(model.getEOL()) + (last && kept.length ? model.getEOL() : ''),
      }], () => null)
    }),
    monaco.languages.registerCodeLensProvider('*', {
      provideCodeLenses: (model) => ({
        dispose() {},
        lenses: findConflicts(model.getValue().split(/\r?\n/)).flatMap(({ start }) =>
          [['current', 'Accept Current'], ['incoming', 'Accept Incoming'], ['both', 'Accept Both']].map(([side, title]) => ({
            range: new monaco.Range(start, 1, start, 1),
            id: `${start}-${side}`,
            command: { id: command, title, arguments: [model.uri, start, side] },
          }))),
      }),
    }),
  ]
}
