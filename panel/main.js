import { watchAgents } from './agents.js'
import { createOffice } from './office.js'
import { graphicsReport } from './graphics-report.js'
import { DEFAULT_HUB, HUBS, hubById } from './hubs.js'
import { createTag, tagText } from './tags.js'

const STATE_TEXT = { working: 'Working', waiting: 'Needs you', blocked: 'Blocked, needs you', done: 'Done' }
const TAGS_HINT = { all: 'Every agent on the floor.', active: 'Working and waiting agents only.', off: 'No name tags on the floor.' }
const ORDER = { waiting: 0, blocked: 0, working: 1, done: 2 }

const $ = (id) => document.getElementById(id)
let agents = []
let selected = null
let office = null
let tab = null // 'agents' | 'settings' | null: which panel of the control bar is open
let currentWing = null
let rosterQuery = ''
let rosterState = 'all'
let activity = []
let activityId = 0

// Settings live in localStorage when the panel may use it, else for this session only.
const SETTINGS_KEY = 'hq.settings'
const CHOICES = {
  tags: ['all', 'active', 'off'],
  tagLabel: ['agent', 'task', 'project'],
  breaks: ['desk', 'relax', 'mingle'],
  camera: ['auto', 'isometric', 'overhead'],
  lighting: ['auto', 'golden', 'overcast', 'night'],
  ceoAvatar: ['man', 'woman'],
}
const settings = {
  hub: DEFAULT_HUB,
  tags: 'all',
  tagLabel: 'agent',
  breaks: 'relax',
  camera: 'auto',
  lighting: 'auto',
  ceoAvatar: 'man',
  city: true,
  saver: false,
  daylight: false,
  tree: false,
  weather: true,
  ticker: true,
}
const SWITCHES = ['city', 'saver', 'daylight', 'tree', 'weather', 'ticker']
const saveSettings = () => {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {}
}
try {
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}')
  for (const key of SWITCHES) {
    if (typeof saved?.[key] === 'boolean') settings[key] = saved[key]
  }
  for (const [key, values] of Object.entries(CHOICES)) {
    if (values.includes(saved?.[key])) settings[key] = saved[key]
  }
  if (hubById(saved?.hub)) settings.hub = saved.hub
} catch {}

// The roster rows and the detail card are built once and updated in place, so a status event
// does not throw away the row or button that has keyboard focus. The roster is only touched while
// it is open.
const setText = (el, text) => {
  if (el.textContent !== text) el.textContent = text
}
const rows = new Map() // agent key -> { el, set(agent) }
const rosterList = $('roster-list')
const rosterSummary = $('roster-summary-text')
const rosterClear = $('roster-clear')
const emptyRoster = Object.assign(document.createElement('div'), { className: 'empty' })
const makeRow = (key) => {
  const el = document.createElement('button')
  el.type = 'button'
  el.innerHTML = `<i aria-hidden="true"></i><span class="name"></span><span class="row-status"></span><span class="sub"></span><span class="desk"></span>`
  const [dot, name, status, sub, desk] = el.children
  el.onclick = () => choose(key === selected ? null : key)
  return {
    el,
    set(agent) {
      el.className = 'row' + (key === selected ? ' selected' : '')
      dot.className = `dot ${agent.state}`
      status.className = `row-status ${agent.state}`
      setText(name, agent.title)
      const wait = needsYou(agent.state) ? ` · ${sinceShort(agent.since)}` : ''
      setText(status, (agent.state === 'blocked' ? 'Blocked' : STATE_TEXT[agent.state]) + wait)
      setText(sub, [agent.label, agent.workspace].filter(Boolean).join(' · '))
      const number = office?.deskOf(key)
      setText(desk, number ? `Desk ${number}` : 'No desk')
    },
  }
}
const sinceShort = (at) => {
  const minutes = Math.floor((Date.now() - at) / 60000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}
const needsYou = (state) => state === 'waiting' || state === 'blocked'
const STATE_FILTER = {
  all: () => true,
  needs: needsYou,
  working: (state) => state === 'working',
  done: (state) => state === 'done',
}
// Search, state and wing narrow the roster; only the rows that pass are in the list, so arrow
// keys move between visible rows alone.
const visibleAgents = (sorted) => {
  const query = rosterQuery.trim().toLowerCase()
  return sorted.filter(
    (a) =>
      STATE_FILTER[rosterState](a.state) &&
      (!currentWing || a.workspace === currentWing) &&
      (!query || [a.title, a.label, a.workspace, a.branch].some((text) => text?.toLowerCase().includes(query))),
  )
}
// The workspaces in the wing picker, rebuilt only when the set changes so an open picker stays put.
const wingPicker = $('roster-wing')
let wingsShown = ''
const renderWings = () => {
  const wings = [...new Set(agents.map((a) => a.workspace).filter(Boolean))]
  if (currentWing && !wings.includes(currentWing)) wings.push(currentWing)
  wings.sort((a, b) => a.localeCompare(b))
  const shown = wings.join('\n')
  if (shown !== wingsShown) {
    wingsShown = shown
    wingPicker.replaceChildren(new Option('All wings', ''), ...wings.map((wing) => new Option(wing, wing)))
  }
  wingPicker.value = currentWing ?? ''
}
const renderRoster = (sorted) => {
  renderWings()
  const live = new Set(sorted.map((a) => a.key))
  for (const [key, row] of rows) {
    if (live.has(key)) continue
    row.el.remove()
    rows.delete(key)
  }
  const shown = visibleAgents(sorted)
  setText(rosterSummary, `${shown.length} of ${sorted.length} agents`)
  rosterClear.hidden = !rosterQuery && !currentWing && rosterState === 'all'
  if (!shown.length) {
    emptyRoster.textContent = sorted.length ? 'No agents match these filters.' : 'No agents running. The desks are ready.'
    return rosterList.replaceChildren(emptyRoster)
  }
  emptyRoster.remove()
  const order = [...shown]
  // Moving a focused row out and back in blurs it; put the focus back where it was.
  const focused = rosterList.contains(document.activeElement) ? document.activeElement : null
  let at = rosterList.firstChild
  for (const item of order) {
    let el = item
    if (!(item instanceof Element)) {
      let row = rows.get(item.key)
      if (!row) rows.set(item.key, (row = makeRow(item.key)))
      row.set(item)
      el = row.el
    }
    if (el === at) at = at.nextSibling
    else rosterList.insertBefore(el, at)
  }
  // Whatever is left after the last visible row is filtered out or an unused heading.
  while (at) {
    const next = at.nextSibling
    at.remove()
    at = next
  }
  if (focused && document.activeElement !== focused && focused.isConnected) focused.focus({ preventScroll: true })
}

const detail = $('detail')
detail.innerHTML = `<button type="button" class="close" title="Close agent details" aria-label="Close agent details">×</button><div class="title"></div><div class="meta"></div><div class="meta"><i aria-hidden="true"></i><span></span></div><button type="button" class="open">Open in Orca</button><button type="button" class="back">Back to floor</button>`
detail.querySelector('.close').onclick = () => choose(null)
detail.querySelector('.back').onclick = () => choose(null)
// vlad mod: jump to the agent's workspace (a bot's chats live in its home workspace).
const openBtn = detail.querySelector('.open')
openBtn.onclick = () => {
  const a = agents.find((x) => x.key === selected)
  if (a?.workspaceId) orca.plugin.request('office.open', { workspaceId: a.workspaceId }).catch((e) => console.warn('[hq] open failed', e?.code ?? e))
}
const renderDetail = () => {
  openBtn.hidden = true
  if (selected === 'you') {
    const [where, status] = detail.querySelectorAll('.meta')
    setText(detail.querySelector('.title'), 'You')
    setText(where, 'The CEO')
    status.firstChild.className = 'dot done'
    setText(status.lastChild, 'Keeping an eye on the office')
    detail.classList.add('open')
    return
  }
  const agent = agents.find((a) => a.key === selected)
  detail.classList.toggle('open', !!agent)
  if (!agent) return
  openBtn.hidden = !agent.openable
  const [where, status] = detail.querySelectorAll('.meta')
  setText(detail.querySelector('.title'), agent.title)
  setText(where, [agent.label, agent.workspace, agent.branch].filter(Boolean).join(' · '))
  status.firstChild.className = `dot ${agent.state}`
  setText(status.lastChild, `${STATE_TEXT[agent.state]} · ${since(agent.since)}`)
}

// "N need you" is a button: each press selects the next agent that needs you, longest waiting
// first, so a glance at the bar and a click find who is stuck.
const tally = () => {
  const count = (test) => agents.filter((a) => test(a.state)).length
  return { working: count(STATE_FILTER.working), needs: count(needsYou), done: count(STATE_FILTER.done) }
}
const nextNeedingYou = () => {
  const needing = agents.filter((a) => needsYou(a.state)).sort((a, b) => a.since - b.since)
  const at = needing.findIndex((a) => a.key === selected)
  return needing[(at + 1) % needing.length]
}
$('counts').addEventListener('click', (e) => {
  if (!e.target.closest('.needs-count')) return
  const agent = nextNeedingYou()
  if (agent) choose(agent.key, true)
})
let countsHtml = ''
const render = () => {
  const { working, needs, done } = tally()
  const html =
    `<span class="working-count"><i class="dot working" aria-hidden="true"></i>${working} working</span>` +
    (needs ? `<button type="button" class="needs-count" title="Show the next agent that needs you"><i class="dot waiting" aria-hidden="true"></i>${needs} need${needs === 1 ? 's' : ''} you</button>` : '') +
    `<span><i class="dot" aria-hidden="true"></i>${done} done</span>`
  if (html !== countsHtml) {
    const refocus = document.activeElement?.classList.contains('needs-count')
    $('counts').innerHTML = countsHtml = html
    if (refocus) $('counts').querySelector('.needs-count')?.focus()
  }

  for (const name of ['agents', 'settings']) $(`tab-${name}`).setAttribute('aria-expanded', String(tab === name))
  $('roster').hidden = tab !== 'agents'
  $('settings').hidden = tab !== 'settings'
  if (tab === 'agents') renderRoster([...agents].sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.since - a.since))
  renderDetail()
}

const since = (at) => {
  const minutes = Math.floor((Date.now() - at) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `for ${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `for ${hours} h` : `for ${Math.floor(hours / 24)} d`
}

const choose = (key, cinematic = false) => {
  selected = key
  office?.select(key, cinematic)
  // Keep the floor visible behind the detail card.
  if (key) tab = null
  render()
}

const openTab = (name) => {
  tab = tab === name ? null : name
  render()
}
$('tab-agents').onclick = () => openTab('agents')
$('tab-settings').onclick = () => openTab('settings')
// Arrow keys, Home and End move between roster rows; Enter or Space selects, as for any button.
// Down from the search field steps into the list.
const rosterSearch = $('roster-search')
$('roster').addEventListener('keydown', (e) => {
  const list = [...rosterList.querySelectorAll('.row')]
  if (e.target === rosterSearch && e.key === 'ArrowDown' && list.length) {
    e.preventDefault()
    return list[0].focus()
  }
  const at = list.indexOf(document.activeElement)
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key]
  if (at < 0 || to === undefined) return
  e.preventDefault()
  list[Math.max(0, Math.min(list.length - 1, to))].focus()
})
rosterSearch.addEventListener('input', () => {
  rosterQuery = rosterSearch.value
  render()
})
$('roster-state').addEventListener('change', (e) => {
  rosterState = e.target.value
  render()
})
// A wing narrows the roster and highlights that workspace in the office.
wingPicker.addEventListener('change', () => {
  currentWing = wingPicker.value || null
  applyOptions()
  render()
})
rosterClear.onclick = () => {
  rosterQuery = ''
  rosterState = 'all'
  currentWing = null
  rosterSearch.value = ''
  for (const radio of document.querySelectorAll('input[name="rosterState"]')) radio.checked = radio.value === 'all'
  wingPicker.value = ''
  applyOptions()
  render()
  rosterSearch.focus()
}


// The activity ticker: the last few changes worth a glance, worked out by comparing each roster
// with the one before. The first roster is the starting point, not news.
const TICKER_SIZE = 3
const ticker = $('ticker')
const ticks = new Map() // activity id -> element
const noteActivity = (next) => {
  const before = new Map(agents.map((a) => [a.key, a.state]))
  const at = Date.now()
  for (const agent of next) {
    const was = before.get(agent.key)
    let what = null
    if (was === undefined) what = 'joined'
    else if (needsYou(agent.state) && !needsYou(was)) what = agent.state === 'blocked' ? 'is blocked' : 'needs you'
    else if (agent.state === 'done' && was !== 'done') what = 'finished'
    if (what) activity.unshift({ id: ++activityId, key: agent.key, title: agent.title, what, state: agent.state, at })
  }
  activity = activity.slice(0, TICKER_SIZE)
}
const renderTicker = () => {
  ticker.hidden = !settings.ticker || !activity.length
  if (ticker.hidden) return
  const live = new Set(activity.map((item) => item.id))
  for (const id of ticks.keys()) if (!live.has(id)) ticks.delete(id)
  const focused = ticker.contains(document.activeElement) ? document.activeElement : null
  ticker.replaceChildren(
    ...activity.map((item) => {
      let li = ticks.get(item.id)
      if (!li) {
        li = document.createElement('li')
        li.innerHTML = `<button type="button"><i aria-hidden="true"></i><span class="who"></span><span class="what"></span><time></time></button>`
        const [dot, who, what, time] = li.firstChild.children
        dot.className = `dot ${item.state}`
        who.textContent = item.title
        what.textContent = item.what
        time.dateTime = new Date(item.at).toISOString()
        time.textContent = new Date(item.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        li.firstChild.title = `Show ${item.title}`
        li.firstChild.onclick = () => agents.some((a) => a.key === item.key) && choose(item.key)
        ticks.set(item.id, li)
      }
      return li
    }),
  )
  if (focused?.isConnected) focused.focus({ preventScroll: true })
}

const inspect = $('inspect')
const showInspect = (info) => {
  if (!info || tab) {
    inspect.hidden = true
    return
  }
  const meta = [info.label, info.workspace, info.branch].filter(Boolean).join(' · ')
  inspect.innerHTML = `<b></b><span></span>`
  inspect.querySelector('b').textContent = info.key ? (info.title || info.label) : `Desk ${info.desk} · empty`
  inspect.querySelector('span').textContent = [meta || info.state, info.desk ? `Desk ${info.desk}` : ''].filter(Boolean).join(' · ')
  inspect.hidden = false
  inspect.style.left = `${Math.max(8, Math.min(info.x + 14, innerWidth - 240))}px`
  inspect.style.top = `${Math.max(8, Math.min(info.y + 14, innerHeight - 70))}px`
}

const form = $('settings')
const hubPicker = $('hubs')
const hubDetails = $('hub-details')
let activeHub = hubById(DEFAULT_HUB)
for (const hub of HUBS) {
  const tile = document.createElement('label')
  tile.className = 'hub'
  tile.style.setProperty('--sky', `url("${hub.skyline}")`)
  tile.innerHTML = `<input type="radio" name="hub" /><b></b><small></small>`
  tile.querySelector('input').value = hub.id
  tile.querySelector('b').textContent = hub.shortName
  tile.querySelector('small').textContent = hub.region
  hubPicker.append(tile)
}
const showHub = (hub) => {
  form.elements.hub.value = hub.id
  hubDetails.textContent = `${hub.shortName} is known for ${hub.knownFor}.`
  const backdrop = $('hub-backdrop')
  if (backdrop.getAttribute('src') !== hub.skyline) backdrop.src = hub.skyline
}
showHub(activeHub)

const switchHub = async (hub, force = false) => {
  if (hub.id === activeHub.id && !force) return
  hubPicker.disabled = true
  hubDetails.textContent = `Moving to ${hub.shortName}…`
  try {
    await office.setHub(hub)
    activeHub = hub
    settings.hub = hub.id
    $('office-location').textContent = hub.shortName
    saveSettings()
    render()
  } catch (error) {
    console.error('[hq] hub switch failed', error)
  } finally {
    showHub(activeHub)
    hubPicker.disabled = false
  }
}

// The tag preview in Settings: three sample agents drawn with the real tag.
const PREVIEW = [
  { state: 'working', kind: 'claude', label: 'Claude Code', title: 'Fix the login flow', workspace: 'my-app' },
  { state: 'waiting', kind: 'codex', label: 'Codex', title: 'Add billing export', workspace: 'billing' },
  { state: 'done', kind: 'gemini', label: 'Gemini', title: 'Write release notes', workspace: 'docs' },
].map((agent) => {
  const tag = createTag()
  $('tag-preview').append(tag.el)
  return { agent, tag }
})
const BREAKS_HINT = {
  desk: 'Finished agents stay seated at their desks.',
  relax: 'Finished agents head to the lounge, café, coffee bar or a game.',
  mingle: 'Finished agents hop between hangouts and seek each other out.',
}
const applyOptions = () => {
  const { hub, ...options } = settings // the hub goes through setHub
  const { city, saver, tagLabel, breaks } = options
  $('backdrop').classList.toggle('skyline-off', !city)
  document.body.classList.toggle('saver', saver)
  for (const { agent, tag } of PREVIEW) {
    const [main, sub] = tagText(agent, tagLabel)
    tag.set({ ...agent, main, sub })
  }
  $('breaks-hint').textContent = BREAKS_HINT[breaks]
  $('tags-hint').textContent = TAGS_HINT[options.tags]
  renderTicker()
  office?.setOptions({ ...options, wing: currentWing })
}

const { elements } = form
for (const key of Object.keys(CHOICES)) elements[key].value = settings[key]
for (const key of SWITCHES) elements[key].checked = settings[key]
applyOptions()
form.addEventListener('change', (event) => {
  if (event.target.name === 'hub') return switchHub(hubById(event.target.value))
  for (const key of Object.keys(CHOICES)) settings[key] = elements[key].value
  for (const key of SWITCHES) settings[key] = elements[key].checked
  saveSettings()
  applyOptions()
  render()
})

addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  const opener = tab && $(`tab-${tab}`)
  tab = null
  choose(null)
  opener?.focus()
})
// Keep "for 3 min" honest while the panel is open.
setInterval(() => selected && renderDetail(), 30000)

// The office places everyone on its first sync, so it must not sync before the roster loads.
let loaded = false
watchAgents((next) => {
  if (loaded) noteActivity(next)
  agents = next
  loaded = true
  renderTicker()
  if (selected && selected !== 'you' && !agents.some((a) => a.key === selected)) choose(null)
  office?.setAgents(agents)
  render()
})
render()

try {
  office = await createOffice($('office'), { onPick: choose, onHover: showInspect })
  applyOptions()
  if (loaded) office.setAgents(agents)
  await switchHub(hubById(settings.hub), true)
  hubPicker.disabled = false
  $('status').remove()
  render()
} catch (error) {
  // The roster, counts and settings keep working without the 3D scene.
  $('status').textContent = `The office could not open: ${error?.message ?? error}. The Agents tab still lists your team.`
  console.error('[hq]', error)
  render()
  // Say why, in the browser's words, so a report carries the cause.
  graphicsReport().then((report) => {
    console.warn(`[hq] graphics report\n${report}`)
    const pre = document.createElement('pre')
    pre.textContent = report
    pre.style.cssText = 'margin:10px 0 0;padding:8px 10px;max-width:92%;overflow:auto;white-space:pre-wrap;text-align:left;font:11px/1.4 ui-monospace,monospace;background:rgba(255,255,255,.7);border-radius:6px;user-select:text;pointer-events:auto'
    const status = $('status')
    status.style.gridAutoFlow = 'row'
    status.style.alignContent = 'center'
    status.append(pre)
  })
}
