import { pathKey } from './paths.js'

/**
 * Changed files by full path, for colouring the Explorer. Git reports paths from the top of the
 * repository (status.root), which can be above the open folder. Matching on the end of the path
 * also marked other files: a changed a.js coloured data.js and src/a.js (GIT-14).
 */
export function gitFileMap(status, rootPath) {
  const map = new Map()
  const top = status?.root || rootPath
  if (!top) return map
  for (const file of status?.files || []) map.set(pathKey(`${top}/${file.path}`), file)
  return map
}
