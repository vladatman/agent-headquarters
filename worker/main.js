// Reads every agent on this Orca host for the HQ panel. A panel can only list the agents of the
// focused workspace; a worker can list every workspace and ask each one for its agents. Agents on
// Orca servers this desktop is paired with are read through the `orca` command (servers.js).

import { createServerReader, runOrca } from './servers.js'
import { createBotReader } from './bots.js'
import { readFile } from 'node:fs/promises'

// One slow workspace must not hold up the whole roster, and a host with many workspaces should
// not get every request at once.
const WORKSPACE_TIMEOUT = 5000
const CONCURRENCY = 6

/** @param {import('orca/worker').OrcaWorkerApi} orca */
export default function activate(orca) {
  const readServers = createServerReader(undefined, (line) => orca.log(line))
  const readBots = createBotReader(runOrca, (line) => orca.log(line))
  orca.panels.handle('office.open', async ({ workspaceId }) => {
    await orca.host.call('workspace.open', { workspaceId })
    return { opened: true }
  })
  orca.panels.handle('office.snapshot', (_input, context) => readOffice(orca, readServers, context?.signal, readBots))
}

/**
 * `servers` names the paired servers whose agents are included: they send no events, so the
 * panel polls while there are any.
 * @param {import('orca/worker').OrcaWorkerApi} orca
 * @param {(signal?: AbortSignal) => Promise<{ servers: string[], agents: OfficeAgent[] }>} readServers
 * @param {AbortSignal | undefined} signal aborts when the panel stops waiting
 * @returns {Promise<{ agents: OfficeAgent[], servers: string[] }>}
 */
async function readOffice(orca, readServers, signal, readBots = async () => []) {
  const [local, remote, bots] = await Promise.all([readLocal(orca, signal), readServers(signal), readBots(signal)])
  const homes = await botHomes(orca, signal)
  const botRows = bots.map((b) => {
    const id = homes.get(b.terminalId.slice(4))
    return id ? { ...b, workspaceId: id, openable: true } : b
  })
  return { agents: [...local.map((a) => ({ ...a, openable: true })), ...remote.agents, ...botRows], servers: remote.servers }
}

async function readLocal(orca, signal) {
  const { workspaces } = await orca.host.call('workspace.list', { includeStatus: true }, { signal })
  // Without status (older hosts) every workspace is asked; with it, only ones with terminals.
  const live = workspaces.filter((w) => (w.status?.terminalCount ?? 1) > 0)
  const perWorkspace = new Array(live.length)
  let next = 0
  const readNext = async () => {
    while (next < live.length && !signal?.aborted) {
      const index = next++
      perWorkspace[index] = await readWorkspace(orca, live[index], signal)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, live.length) }, readNext))
  return perWorkspace.flat().filter(Boolean)
}

async function readWorkspace(orca, workspace, signal) {
  const timeout = AbortSignal.timeout(WORKSPACE_TIMEOUT)
  try {
    const { agents } = await orca.host.call(
      'agents.list',
      { workspaceId: workspace.id },
      { signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
    )
    return agents.map((agent) => ({
      ...agent,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      project: workspace.project ?? null,
      branch: workspace.branch,
    }))
  } catch (error) {
    orca.log(`agents.list ${workspace.name}: ${error?.code ?? error}`)
    return []
  }
}

/**
 * @typedef {{
 *   terminalId: string | null, title: string | null, agent: string | null,
 *   state: 'working' | 'blocked' | 'waiting' | 'done', stateStartedAt: number,
 *   sessionId?: string | null, task?: { title: string } | null,
 *   workspaceId: string, workspaceName: string, project: string | null, branch: string | null,
 *   server?: string,
 * }} OfficeAgent
 */

// vlad mod: a bot's home folder is a workspace at <...>/.orca/bots/<dir>; its bot.json names the bot.
// Opening that workspace shows the bot's chat tabs. Returns Map(botId -> workspaceId).
async function botHomes(orca, signal) {
  const homes = new Map()
  try {
    const { workspaces } = await orca.host.call('workspace.list', {}, { signal })
    for (const w of workspaces) {
      if (!/[\\/]\.orca[\\/]bots[\\/][^\\/]+[\\/]?$/.test(String(w.path))) continue
      try {
        const { id } = JSON.parse(await readFile(`${w.path}/bot.json`, 'utf8'))
        if (id) homes.set(id, w.id)
      } catch {}
    }
  } catch (error) {
    orca.log(`bot homes: ${error?.code ?? error}`)
  }
  return homes
}
