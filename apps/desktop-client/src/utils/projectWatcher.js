/**
 * Watch the open folder for the whole time it is open, whatever the sidebar shows.
 * Open tabs must follow the disk after a Pull or a branch change in the Git panel too,
 * not only while the Explorer is visible (DATA-20).
 *
 * Changes come in bursts (a checkout touches many files), so onChange runs once the burst is over.
 */
export function startProjectWatcher(fs, rootPath, onChange, delay = 500) {
  if (!fs?.onChanged || !rootPath) return () => {}
  fs.watchProject?.(rootPath)
  let timer = null
  const unsubscribe = fs.onChanged(() => {
    clearTimeout(timer)
    timer = setTimeout(onChange, delay)
  })
  return () => {
    clearTimeout(timer)
    unsubscribe()
  }
}
