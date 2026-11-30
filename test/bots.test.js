import test from 'node:test'
import assert from 'node:assert/strict'
import { createBotReader } from '../worker/bots.js'

test('bots become office people: recent chat = working, paused skipped, a failing chat call still lists the bot', async () => {
  const now = 1_000_000
  const run = async (args) => {
    if (args[1] === 'item') return { items: args[4] === 'B' ? [{ title: 'Pick a sender' }] : [] }
    if (args[1] === 'list') return { bots: [{ id: 'a', name: 'A', agent: 'claude' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C', paused: true }] }
    if (args[3] === 'A') return { chats: [{ lastActivityAt: now - 5000, lastAsked: 'do X' }, { lastActivityAt: 1, closed: true }] }
    if (args[1] === 'chats') throw new Error('boom')
    return {}
  }
  const bots = await createBotReader(run, () => {}, () => now)()
  assert.deepEqual(bots.map((b) => [b.title, b.state, b.task]), [['A: do X', 'working', null], ['B: Pick a sender', 'waiting', null]])
})
