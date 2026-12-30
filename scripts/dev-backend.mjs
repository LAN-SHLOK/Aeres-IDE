// Starts the Python backend from its venv on Windows, macOS and Linux (REL-32).
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const backend = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'python-backend')
const python = process.platform === 'win32'
  ? join(backend, 'venv', 'Scripts', 'python.exe')
  : join(backend, 'venv', 'bin', 'python')

if (!existsSync(python)) {
  console.error('The backend has no venv yet. Run npm run setup first.')
  process.exit(1)
}
const child = spawn(python, ['main.py'], { cwd: backend, stdio: 'inherit' })
child.on('exit', code => process.exit(code ?? 0))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
