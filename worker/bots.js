// vlad mod: Orca bots (Home chats) as office people. The plugin API lists only agents that run in a
// workspace terminal, so bots never show up; `orca bot list` and `orca bot chats` know them.
// shortcut: a bot is "working" while any of its chats was active in the last minute, else "done";
// the CLI has no per-chat state, so no "waiting". Upgrade when `orca bot chats` reports one.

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
              try {
                const { chats = [] } = await run(['bot', 'chats', '--bot', bot.name], signal)
                const last = Math.max(0, ...chats.filter((c) => !c.closed).map((c) => c.lastActivityAt ?? 0))
                return toOfficeBot(bot, last, now())
              } catch (error) {
                log(`bot chats ${bot.name}: ${error?.message ?? error}`)
                return toOfficeBot(bot, 0, now())
              }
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

export function toOfficeBot(bot, lastActivityAt, nowMs) {
  const working = lastActivityAt > 0 && nowMs - lastActivityAt < ACTIVE_MS
  return {
    terminalId: `bot:${bot.id}`,
    sessionId: null,
    title: bot.name,
    agent: bot.agent ?? 'claude',
    state: working ? 'working' : 'done',
    stateStartedAt: lastActivityAt || nowMs,
    task: null,
    workspaceId: `bot:${bot.id}`,
    workspaceName: bot.name,
    project: 'Bots',
    branch: null,
  }
}
