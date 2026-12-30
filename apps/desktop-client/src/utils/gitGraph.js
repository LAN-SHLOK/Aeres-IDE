/**
 * Assign commits (newest first, children before parents) to coloured lanes.
 * A lane is { id, color }: the commit it is heading towards. Each row holds the lanes
 * entering it (above), the lanes leaving it (below), and the lines to draw between them.
 */
export function layoutGraph(commits, colorCount) {
  let lanes = []
  let nextColor = 0
  const newColor = () => nextColor++ % colorCount

  return commits.map((commit) => {
    const above = lanes
    const matched = above.findIndex((lane) => lane.id === commit.id)
    const column = matched === -1 ? above.length : matched
    const color = matched === -1 ? newColor() : above[matched].color

    const below = []
    const lines = [] // { from, to, color, kind: 'pass' | 'in' | 'out' }
    const [firstParent, ...otherParents] = commit.parents

    const continueToFirstParent = () => {
      if (!firstParent) return
      lines.push({ from: column, to: below.length, color, kind: 'out' })
      below.push({ id: firstParent, color })
    }

    above.forEach((lane, i) => {
      if (lane.id !== commit.id) {
        lines.push({ from: i, to: below.length, color: lane.color, kind: 'pass' })
        below.push(lane)
        return
      }
      lines.push({ from: i, to: column, color: lane.color, kind: 'in' })
      if (i === matched) continueToFirstParent()
    })
    if (matched === -1) continueToFirstParent()

    for (const parent of otherParents) {
      let to = below.findIndex((lane) => lane.id === parent)
      if (to === -1) {
        to = below.length
        below.push({ id: parent, color: newColor() })
      }
      lines.push({ from: column, to, color: below[to].color, kind: 'out' })
    }

    lanes = below
    return { commit, column, color, lines, below, width: Math.max(above.length, below.length, column + 1) }
  })
}
