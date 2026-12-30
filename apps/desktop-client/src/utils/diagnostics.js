/**
 * RUN-28: turn a problem report into an editor marker.
 * Language servers send { range: { start, end } (0-based), severity: 1-4 }.
 * The save-time checks in Rust (check_diagnostics) send a flat shape:
 * { line, startColumn, endLine, endColumn } (1-based) and severity "Error" / "Warning" / "Info".
 */
const SEVERITY_NUMBERS = { 1: 'error', 2: 'warning', 3: 'info', 4: 'info' }

function severityName(severity) {
  if (typeof severity === 'number') return SEVERITY_NUMBERS[severity] || 'info'
  const name = String(severity || '').toLowerCase()
  if (name.startsWith('err')) return 'error'
  if (name.startsWith('warn')) return 'warning'
  return name ? 'info' : 'error'
}

const atLeast1 = (value, fallback) => (Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback)

export function toMarker(d) {
  if (d?.range?.start) {
    const { start, end = start } = d.range
    return {
      message: d.message || '',
      source: d.source,
      line: (start.line ?? 0) + 1,
      startColumn: (start.character ?? 0) + 1,
      endLine: (end.line ?? start.line ?? 0) + 1,
      endColumn: (end.character ?? start.character ?? 0) + 1,
      severity: severityName(d.severity ?? 1),
    }
  }
  const line = atLeast1(Number(d?.line), 1)
  const startColumn = atLeast1(Number(d?.startColumn ?? d?.column), 1)
  const endLine = Math.max(line, atLeast1(Number(d?.endLine), line))
  // No end column: mark to the end of the line
  const endColumn = atLeast1(Number(d?.endColumn), endLine === line ? 1000 : 1)
  return { message: d?.message || '', source: d?.source, line, startColumn, endLine, endColumn, severity: severityName(d?.severity) }
}

export const toMarkers = (diagnostics) => (diagnostics || []).map(toMarker)
