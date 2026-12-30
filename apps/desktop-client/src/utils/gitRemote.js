/**
 * Push, pull and fetch, always with the saved login. Fetch used to be called without it,
 * so private repositories asked for the username and token on every fetch (GIT-12).
 */
export function runRemote(git, action, rootPath, auth) {
  if (action === 'push') return git.push(rootPath, false, auth)
  if (action === 'pull') return git.pull(rootPath, auth)
  if (action === 'fetch') return git.fetch(rootPath, auth)
  return git[action](rootPath)
}
