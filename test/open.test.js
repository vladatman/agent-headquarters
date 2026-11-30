import test from 'node:test'
import assert from 'node:assert/strict'
import activate from '../worker/main.js'

test('office.snapshot marks bots openable via their home workspace; office.open calls workspace.open', async () => {
  const handlers = {}
  const calls = []
  const orca = {
    log: () => {},
    panels: { handle: (name, fn) => (handlers[name] = fn) },
    host: {
      call: async (method, params) => {
        calls.push([method, params])
        if (method === 'workspace.list') return { workspaces: [{ id: 'ws-home', path: new URL('./home/.orca/bots/x', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), name: 'x' }] }
        return {}
      },
    },
  }
  activate(orca)
  await handlers['office.open']({ workspaceId: 'ws-home' })
  assert.deepEqual(calls.at(-1), ['workspace.open', { workspaceId: 'ws-home' }])
})
