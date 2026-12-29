import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { cpSync, createReadStream, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = fileURLToPath(new URL('.', import.meta.url))
const monacoRoot = createRequire(import.meta.url).resolve('monaco-editor/package.json').replace(/package\.json$/, '')
const monacoVs = join(monacoRoot, 'min', 'vs')
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.json': 'application/json' }

// Serve Monaco from the app itself instead of a CDN, in dev and in the packaged build.
function bundledMonaco() {
  return {
    name: 'bundled-monaco',
    configureServer(server) {
      server.middlewares.use('/monaco/vs', (req, res, next) => {
        const file = resolve(monacoVs, '.' + decodeURIComponent(req.url.split('?')[0]))
        if (!file.startsWith(monacoVs + sep) || !existsSync(file) || !extname(file)) return next()
        res.setHeader('Content-Type', MIME[extname(file)] || 'application/octet-stream')
        createReadStream(file).pipe(res)
      })
    },
    writeBundle(options) {
      cpSync(monacoVs, join(options.dir, 'monaco', 'vs'), { recursive: true })
    },
  }
}

export default defineConfig({
  plugins: [react(), bundledMonaco()],
  base: './',
  resolve: {
    alias: {
      'monaco-editor/esm/vs/editor/editor.api': join(appDir, 'src/utils/monacoGlobal.js'),
    },
  },
  build: { outDir: 'dist', emptyOutDir: true, target: 'esnext' },
  server: {
    port: 5174,
    strictPort: true,
    host: '127.0.0.1',
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
})
