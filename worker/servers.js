// Agents on paired Orca servers. A desktop Orca can be paired with servers (`orca environment
// list`) whose agents its plugin API never reports; the `orca` command reads them with
// `orca agent list --environment <server>`. Read-only: nothing here writes to any Orca.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const CLI_TIMEOUT = 8000
const SERVERS_TTL = 60000 // re-read the paired servers this often

// The CLI that ships inside Orca, else whatever `orca` is on PATH.
// vlad mod: on Windows a bare `orca` resolves to Orca.exe (the app, run as Node), so use bin\orca.exe.
const cliPath = () => {
  const bins = process.platform === 'win32'
    ? [process.env.ORCA_CLI_BIN_DIR, join(process.env.LOCALAPPDATA ?? '', 'Programs', 'orca', 'resources', 'bin')]
    : [process.env.ORCA_CLI_BIN_DIR, '/Applications/Orca.app/Contents/Resources/bin']
  const name = process.platform === 'win32' ? 'orca.exe' : 'orca'
  for (const dir of bins) {
    if (dir && existsSync(join(dir, name))) return join(dir, name)
  }
  return 'orca'
}

/** Runs `orca <args> --json` and resolves with its `result`; rejects on any failure. */
export function runOrca(args, signal) {
  return new Promise((resolve, reject) => {
    execFile(cliPath(), [...args, '--json'], { timeout: CLI_TIMEOUT, signal, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(error)
      try {
        const answer = JSON.parse(stdout)
        if (answer?.ok === false) return reject(new Error(answer.error?.message ?? 'orca failed'))
        resolve(answer?.result ?? answer)
      } catch (parseError) {
        reject(parseError)
      }
    })
  })
}

/**
 * Remembers the paired servers for a while and lists each one's agents as office agents.
 * `run(args, signal)` is runOrca (replaceable in tests); `log` reports per-server failures.
 */
export function createServerReader(run = runOrca, log = () => {}) {
  let servers = []
  let serversAt = -Infinity
  const listServers = async (signal) => {
    if (Date.now() - serversAt < SERVERS_TTL) return servers
    try {
      const { environments = [] } = await run(['environment', 'list'], signal)
      servers = environments.map((env) => env.name ?? env.id).filter(Boolean)
    } catch (error) {
      log(`environment list: ${error?.message ?? error}`)
      servers = []
    }
    serversAt = Date.now()
    return servers
  }
  return async function readServers(signal) {
    const names = await listServers(signal)
    const perServer = await Promise.all(
      names.map(async (server) => {
        try {
          const { agents = [] } = await run(['agent', 'list', '--environment', server], signal)
          return agents.filter((agent) => agent.agent).map((agent) => toOfficeAgent(server, agent))
        } catch (error) {
          log(`agent list --environment ${server}: ${error?.message ?? error}`)
          return []
        }
      }),
    )
    return { servers: names, agents: perServer.flat() }
  }
}

// `orca agent list` rows in the shape agents.list gives the panel. Keys carry the server name so
// two servers (or a server and this Mac) never collide.
function toOfficeAgent(server, agent) {
  return {
    terminalId: `${server}:${agent.paneKey ?? agent.orcaSessionId ?? agent.title}`,
    sessionId: null,
    title: agent.title ?? null,
    agent: agent.agent,
    state: agent.state,
    stateStartedAt: agent.updatedAt ?? Date.now(),
    task: null,
    workspaceId: `${server}:${agent.worktreeId ?? agent.workspace}`,
    workspaceName: agent.workspace ?? '',
    project: agent.repo ?? null,
    branch: null,
    server,
  }
}
