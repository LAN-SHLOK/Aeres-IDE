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

const REASONS = { secret: 'Secrets', generated: 'Made by tools', OS: 'System files', editor: 'Editor files' }
const TYPE_NAMES = { node: 'Node.js', python: 'Python', rust: 'Rust', maven: 'Java (Maven)', gradle: 'Java (Gradle)', dotnet: '.NET', go: 'Go' }

/** The question shown before rules are added: each rule with why it is suggested. */
export function gitignoreQuestion(check) {
  const types = (check.types || []).map((t) => TYPE_NAMES[t] || t)
  const lines = [`Project type: ${types.length ? types.join(', ') : 'not detected'}`, '']
  for (const [reason, title] of Object.entries(REASONS)) {
    const rules = check.suggestions.filter((s) => s.reason === reason)
    if (!rules.length) continue
    lines.push(`${title}:`)
    for (const s of rules) lines.push(`  ${s.rule}  (${s.detail})`)
    lines.push('')
  }
  lines.push('Add these rules to the end of .gitignore? Lines already in it are not changed.')
  return lines.join('\n')
}

/** "Suggest .gitignore rules": show the rules and why, and add them only when the user agrees.
 *  Returns the number of rules added (0 when there was nothing to add or the user said no). */
export async function suggestGitignore(rootPath, { showToast = () => {} } = {}) {
  const git = window.electron.git
  const check = await git.uploadCheck(rootPath)
  const suggestions = check.suggestions || []
  if (!suggestions.length) {
    showToast('.gitignore already has all the suggested rules.')
    return 0
  }
  if (!(await askUser(gitignoreQuestion({ ...check, suggestions }), { ok: 'Add rules', cancel: 'Cancel' }))) return 0
  const result = await git.addIgnores(rootPath)
  const added = result?.added?.length ?? suggestions.length
  showToast(added === 1 ? 'Added 1 rule to .gitignore.' : `Added ${added} rules to .gitignore.`)
  return added
}
