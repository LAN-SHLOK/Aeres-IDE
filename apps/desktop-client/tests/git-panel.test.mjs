// Run with: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runRemote } from '../src/utils/gitRemote.js'
import { createPromptRegistry } from '../src/utils/promptRegistry.js'
import { gitFileMap } from '../src/utils/gitDecorations.js'

test('push, pull and fetch all get the saved login (GIT-12)', async () => {
  const calls = []
  const git = {
    push: (...a) => calls.push(['push', ...a]),
    pull: (...a) => calls.push(['pull', ...a]),
    fetch: (...a) => calls.push(['fetch', ...a]),
  }
  const auth = { username: 'me', token: 't' }
  for (const action of ['push', 'pull', 'fetch']) await runRemote(git, action, 'C:/r', auth)
  assert.deepEqual(calls, [['push', 'C:/r', false, auth], ['pull', 'C:/r', auth], ['fetch', 'C:/r', auth]])
})

test('closing the panel cancels open questions, so the action finishes (GIT-13)', async () => {
  const prompts = createPromptRegistry()
  let shown = null
  let finished = false
  const action = (async () => {
    try {
      return await prompts.ask((resolve) => { shown = resolve })
    } finally {
      finished = true // where GitPanel clears "Pushing..." from the status bar
    }
  })()
  assert.equal(typeof shown, 'function')
  assert.equal(prompts.open, 1)
  prompts.cancelAll()
  assert.equal(await action, null)
  assert.ok(finished)
  assert.equal(prompts.open, 0)
  shown('late answer') // a click after closing changes nothing
})

test('an answered question is not cancelled later', async () => {
  const prompts = createPromptRegistry()
  const answer = prompts.ask((resolve) => resolve({ username: 'me' }))
  prompts.cancelAll()
  assert.deepEqual(await answer, { username: 'me' })
})

test('only the changed file is coloured, not files with the same ending (GIT-14)', () => {
  const status = { root: 'C:/Users/me/repo', files: [{ x: 'M', y: ' ', path: 'a.js' }, { x: '?', y: '?', path: 'src/new folder/b.py' }] }
  const map = gitFileMap(status, 'C:\\Users\\me\\repo')
  assert.ok(map.get('c:/users/me/repo/a.js'))
  assert.equal(map.get('c:/users/me/repo/data.js'), undefined)
  assert.equal(map.get('c:/users/me/repo/src/a.js'), undefined)
  assert.ok(map.get('c:/users/me/repo/src/new folder/b.py'))
})

test('a project opened inside a repository uses the repository top for paths', () => {
  const status = { root: 'C:/repo', files: [{ x: 'M', y: ' ', path: 'apps/web/a.js' }] }
  const map = gitFileMap(status, 'C:/repo/apps/web')
  assert.ok(map.get('c:/repo/apps/web/a.js'))
  assert.equal(gitFileMap({ files: [{ path: 'x' }] }, null).size, 0)
})
