// Live roster of every agent on this Orca host and the Orca servers it is paired with, normalized
// for the office.
//
// watchAgents(onChange) calls onChange(agents) with the full list whenever it changes and
// returns a function that stops watching. Each agent:
//   { key, label, kind, title, workspace, branch, state, since }
// `state` is 'working' | 'waiting' | 'blocked' | 'done'. `key` is stable for the agent's life.

const AGENT_NAMES = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini',
  omp: 'omp',
  opencode: 'OpenCode',
  opencode2: 'OpenCode',
  cursor: 'Cursor',
  copilot: 'Copilot',
  droid: 'Droid',
  grok: 'Grok',
  kimi: 'Kimi',
}

// How long one roster read may take before it counts as failed, and how often to re-read even
// without events, in case the host never reports an agent's exit. Agents on paired servers send
// no events at all, so while there are any the roster is re-read every few seconds instead.
const SNAPSHOT_TIMEOUT = 10000
const HOST_TIMEOUT = 8000
const RESYNC_EVERY = 60000
const SERVER_POLL = 10000

export function watchAgents(onChange) {
  /** @type {Map<string, ReturnType<typeof normalize>>} */
  let byKey = new Map()
  let timer = 0
  let stopped = false
  let loading = Promise.resolve()
  let inFlight = false
  let loadedAt = 0
  let servers = false

  const emit = () => onChange([...byKey.values()])

  const load = async () => {
    if (stopped) return
    inFlight = true
    try {
      const roster = await readAll()
      if (stopped) return
      byKey = new Map(roster.rows.map((row) => [row.key, row]))
      servers = roster.servers
      loadedAt = Date.now()
      emit()
    } catch (error) {
      console.warn(`[hq] roster unavailable (${error?.code ?? error})`)
    } finally {
      inFlight = false
    }
  }
  const refresh = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      loading = loading.then(load, load)
    }, 250)
  }

  const subscriptions = [
    orca.on('agent.status.changed', (event) => {
      // A snapshot already in flight may contain the old state; read again after it finishes.
      if (inFlight) refresh()
      const row = (event.terminalId && byKey.get(event.terminalId)) ||
        (event.sessionId && [...byKey.values()].find((agent) => agent.sessionId === event.sessionId))
      if (!row) return refresh()
      row.state = event.state
      row.since = event.mainAgent?.stateStartedAt ?? event.receivedAt ?? Date.now()
      if (event.title) row.title = cleanTitle(event.title) || row.title
      emit()
    }),
    orca.on('workspace.created', refresh),
    orca.on('workspace.removed', refresh),
    orca.on('workspace.changed', refresh),
  ]
  refresh()
  const resync = setInterval(() => {
    if (!document.hidden && (servers || Date.now() - loadedAt >= RESYNC_EVERY)) refresh()
  }, SERVER_POLL)

  return () => {
    stopped = true
    clearTimeout(timer)
    clearInterval(resync)
    for (const sub of subscriptions) typeof sub === 'function' ? sub() : sub?.dispose?.()
  }
}

// Warn once when the roster source changes, not on every refresh.
let source = null
const useSource = (next, message) => {
  if (source !== next) console.warn(message)
  source = next
}

async function readAll() {
  try {
    const answer = await orca.plugin.request('office.snapshot', {}, { timeoutMs: SNAPSHOT_TIMEOUT })
    const agents = answer?.agents ?? answer?.output?.agents ?? []
    const servers = (answer?.servers ?? answer?.output?.servers ?? []).length > 0
    if (source === 'focused') console.warn('[hq] all-workspace roster available again')
    source = 'all'
    return { rows: keyed(agents), servers }
  } catch (error) {
    // No worker (not approved or not running): the focused workspace is still readable here.
    useSource('focused', `[hq] all-workspace roster unavailable (${error?.code ?? error}); showing the focused workspace`)
    const signal = AbortSignal.timeout(HOST_TIMEOUT)
    const [{ agents }, context] = await Promise.all([
      orca.host.call('agents.list', {}, { signal }),
      orca.host.call('workspace.readContext', {}, { signal }).catch(() => null),
    ])
    const rows = keyed(
      agents.map((agent) => ({
        ...agent,
        workspaceId: context?.workspaceId ?? 'focused',
        workspaceName: context?.displayName ?? '',
        branch: context?.branch ?? null,
      })),
    )
    return { rows, servers: false }
  }
}

// Agents without a terminal or session are keyed by workspace, kind and order, not by title:
// titles change while an agent works, and a new key would send it to a new desk.
function keyed(agents) {
  const seen = new Map()
  return agents.map((agent) => {
    let key = agent.terminalId ?? agent.sessionId
    if (!key) {
      const base = `${agent.workspaceId}:${agent.agent ?? 'agent'}`
      const n = seen.get(base) ?? 0
      seen.set(base, n + 1)
      key = `${base}#${n}`
    }
    return normalize(agent, key)
  })
}

function normalize(agent, key) {
  const kind = agent.agent ?? 'agent'
  const label = AGENT_NAMES[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1)
  return {
    key,
    sessionId: agent.sessionId ?? null,
    label,
    kind,
    title: cleanTitle(agent.task?.title ?? agent.title ?? '') || label,
    // "CoT-Atlas" for a project's main checkout, "CoT-Atlas / fix-login" for one of its worktrees.
    workspace: [agent.project, agent.workspaceName === agent.branch && agent.project ? null : agent.workspaceName]
      .filter(Boolean)
      .join(' / '),
    branch: agent.branch ?? null,
    state: agent.state,
    since: agent.stateStartedAt ?? Date.now(),
    workspaceId: agent.workspaceId ?? null,
    openable: agent.openable === true,
  }
}

// Terminal titles carry spinners, agent glyphs and emoji ("⠋ π - 🐳 ORCA: Fix login").
function cleanTitle(title) {
  return title
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^\S{1,2}\s+-\s+/u, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}
