import test from 'node:test'
import assert from 'node:assert/strict'
import { createBotReader } from '../worker/bots.js'

test('bots become office people: recent chat = working, paused skipped, a failing chat call still lists the bot', async () => {
  const now = 1_000_000
  const run = async (args) => {
    if (args[1] === 'list') return { bots: [{ id: 'a', name: 'A', agent: 'claude' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C', paused: true }] }
    if (args[3] === 'A') return { chats: [{ lastActivityAt: now - 5000 }, { lastActivityAt: 1, closed: true }] }
    throw new Error('boom')
  }
  const bots = await createBotReader(run, () => {}, () => now)()
  assert.deepEqual(bots.map((b) => [b.title, b.state, b.terminalId]), [['A', 'working', 'bot:a'], ['B', 'done', 'bot:b']])
})
