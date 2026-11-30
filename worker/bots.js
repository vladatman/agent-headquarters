// vlad mod: Orca bots (Home chats) as office people. The plugin API lists only agents that run in a
// workspace terminal, so bots never show up; `orca bot list` and `orca bot chats` know them.
// State: "waiting" when the bot has an item in Needs you (the task shows that item's title), else
// "working" while any chat was active in the last minute, else "done". The task line shows what the
// bot was last asked, which stands in for opening its chat (the panel opens nothing on click anyway).

const BOTS_TTL = 10000
const ACTIVE_MS = 60000

export function createBotReader(run, log = () => {}, now = Date.now) {
  let cache = []
  let at = -Infinity
  return async function readBots(signal) {
    if (now() - at < BOTS_TTL) return cache
    try {
      const { bots = [] } = await run(['bot', 'list'], signal)
      cache = (
        await Promise.all(
          bots
            .filter((bot) => !bot.paused)
            .map(async (bot) => {
              // Chats and Needs-you items are read apart: one failing must not hide the other.
              let chats = []
              let needs = null
              try {
                ;({ chats = [] } = await run(['bot', 'chats', '--bot', bot.name], signal))
              } catch (error) {
                log(`bot chats ${bot.name}: ${error?.message ?? error}`)
              }
              try {
                const { items = [] } = await run(['bot', 'item', 'list', '--bot', bot.name, '--status', 'needs-you'], signal)
                needs = items[0]?.title ?? null
              } catch (error) {
                log(`bot item list ${bot.name}: ${error?.message ?? error}`)
              }
              const open = chats.filter((c) => !c.closed)
              const last = Math.max(0, ...open.map((c) => c.lastActivityAt ?? 0))
              return toOfficeBot(bot, last, now(), needs, open.find((c) => c.lastActivityAt === last)?.lastAsked)
            }),
        )
      ).filter(Boolean)
    } catch (error) {
      log(`bot list: ${error?.message ?? error}`)
      cache = []
    }
    at = now()
    return cache
  }
}

export function toOfficeBot(bot, lastActivityAt, nowMs, needs = null, lastAsked = null) {
  const working = lastActivityAt > 0 && nowMs - lastActivityAt < ACTIVE_MS
  const said = needs ?? lastAsked
  const text = said ? String(said).replace(/\s+/g, ' ').slice(0, 80) : ''
  return {
    terminalId: `bot:${bot.id}`,
    sessionId: null,
    title: text ? `${bot.name}: ${text}` : bot.name,
    agent: bot.agent ?? 'claude',
    state: needs ? 'waiting' : working ? 'working' : 'done',
    stateStartedAt: lastActivityAt || nowMs,
    task: null,
    workspaceId: `bot:${bot.id}`,
    workspaceName: bot.name,
    project: 'Bots',
    branch: null,
  }
}
