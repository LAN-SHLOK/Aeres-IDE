/** Checks to do before every file of a project is committed and uploaded. */
import { askUser } from './ask.js'

/** Offer to protect secrets and generated folders. Returns false when the user stops the upload. */
export async function confirmUpload(rootPath) {
  const git = window.electron.git
  let check = await git.uploadCheck(rootPath)
  if (check.secrets.length || check.bulky.length) {
    const list = [...check.secrets, ...check.bulky].slice(0, 10).join('\n')
    if (await askUser(`These files should normally not be uploaded:\n\n${list}\n\nAdd them to .gitignore first? (recommended)`)) {
      await git.addIgnores(rootPath)
      check = await git.uploadCheck(rootPath)
    }
  }
  if (check.secrets.length) {
    return await askUser(`WARNING: these files may contain passwords or keys and WILL be uploaded:\n\n${check.secrets.slice(0, 10).join('\n')}\n\nUpload them anyway?`)
  }
  return await askUser(`${check.total} files will be committed and uploaded. Continue?`)
}
