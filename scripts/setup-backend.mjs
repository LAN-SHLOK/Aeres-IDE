// Makes the backend venv and installs its packages, the same way on every system (REL-32).
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const backend = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'python-backend')
const windows = process.platform === 'win32'
const venvPython = windows ? join(backend, 'venv', 'Scripts', 'python.exe') : join(backend, 'venv', 'bin', 'python')

function run(command, args) {
  console.log(`> ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { cwd: backend, stdio: 'inherit' })
  return result.status === 0
}

if (!existsSync(venvPython)) {
  // Windows has the py launcher; other systems call it python3
  const made = windows ? (run('py', ['-3', '-m', 'venv', 'venv']) || run('python', ['-m', 'venv', 'venv'])) : run('python3', ['-m', 'venv', 'venv'])
  if (!made) {
    console.error('Could not make the venv. Install Python 3.11 to 3.13 and try again.')
    process.exit(1)
  }
}
if (!run(venvPython, ['-m', 'pip', 'install', '-r', 'requirements.txt'])) process.exit(1)
