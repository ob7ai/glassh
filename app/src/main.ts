import './style.css'
import { OsEventTypeList, type EvenHubEvent } from '@evenrealities/even_hub_sdk'
import { getBridge, enqueue } from './bridge'
import { ConfigStore, hostKeyId, newId, normalizePrivateKey, type Host } from './config'
import { Glasses, TERM_ROWS, renderTerminal } from './glasses'
import { Session } from './session'

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!

const IDLE_SCREEN = [
  'GLASSH',
  'Glasses Live Access Secure SHell',
  '',
  'No active session.',
  'Pick a host in the Even app to connect.',
  '',
  'Double-tap: exit',
].join('\n')

const bridge = await getBridge()
const store = new ConfigStore(bridge)
const config = await store.load()
const glasses = new Glasses(bridge)

$('#bridge-status').textContent = bridge
  ? 'Connected to Even app'
  : 'No Even app bridge — browser preview only (glasses output mirrored below)'

if (bridge) {
  const ok = await glasses.init(IDLE_SCREEN)
  if (!ok) console.warn('glasses page setup failed')
  bridge.onEvenHubEvent(onGlassesEvent)
}

let active: Session | null = null

// ---------------------------------------------------------------- session

function connect(host: Host) {
  const key = config.keys.find((k) => k.id === host.keyId)
  if (!key) return alertBox(`Host "${host.label || host.host}" has no key — edit it and pick one.`)
  active?.disconnect()

  const session = new Session({
    host,
    key,
    gatewayUrl: config.gateway.url,
    gatewayToken: config.gateway.token,
    cols: config.term.cols,
    rows: TERM_ROWS,
    verifyHostKey: (fp) => verifyHostKey(host, fp),
  })
  active = session
  session.onChange(() => scheduleRender(session))
  session.connect()

  $('#session').hidden = false
  $('#session-title').textContent = session.title
  scheduleRender(session)
  $('#session').scrollIntoView({ behavior: 'smooth' })
}

let renderQueued = false
function scheduleRender(session: Session) {
  if (renderQueued) return
  renderQueued = true
  requestAnimationFrame(() => {
    renderQueued = false
    if (session !== active) return
    render(session)
  })
}

function render(session: Session) {
  const status = $('#session-status')
  if (session.state === 'connected') {
    const rows = renderTerminal(session.term)
    const text = rows.join('\n')
    $('#preview').textContent = text
    status.textContent = `connected · ${session.term.cols}×${session.term.rows}`
    glasses.show(text)
    return
  }
  const label = session.state === 'connecting' ? 'Connecting…' : session.state === 'error' ? 'Error' : 'Disconnected'
  status.textContent = `${label}${session.message ? ': ' + session.message : ''}`
  const screen = [session.title, '', label, session.message, '', 'Double-tap: exit'].join('\n')
  $('#preview').textContent = screen
  glasses.show(screen)
}

function verifyHostKey(host: Host, fp: string): Promise<boolean> {
  const id = hostKeyId(host)
  const known = config.knownHosts[id]
  if (known === fp) return Promise.resolve(true)
  if (known) {
    alertBox(`HOST KEY CHANGED for ${id}!\nsaved: ${known}\nserver: ${fp}\nRefusing to connect. If this is expected, use "Forget host key" on the host.`)
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    const box = $('#hostkey')
    $('#hostkey-text').textContent = `First connection to ${id}. Verify this fingerprint matches the server (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub):`
    $('#hostkey-fp').textContent = fp
    box.hidden = false
    box.scrollIntoView({ behavior: 'smooth' })
    const done = async (accept: boolean) => {
      box.hidden = true
      $('#hostkey-accept').onclick = $('#hostkey-reject').onclick = null
      if (accept) {
        config.knownHosts[id] = fp
        await store.save()
      }
      resolve(accept)
    }
    $('#hostkey-accept').onclick = () => done(true)
    $('#hostkey-reject').onclick = () => done(false)
  })
}

function onGlassesEvent(ev: EvenHubEvent) {
  if (ev.textEvent) {
    const t = ev.textEvent.eventType ?? 0
    const term = active?.term
    if (!term) return
    // Swipes page through scrollback; the render shows the viewport.
    if (t === OsEventTypeList.SCROLL_TOP_EVENT) term.scrollLines(-(TERM_ROWS - 2))
    else if (t === OsEventTypeList.SCROLL_BOTTOM_EVENT) term.scrollLines(TERM_ROWS - 2)
    scheduleRender(active!)
    return
  }
  if (ev.sysEvent) {
    const t = ev.sysEvent.eventType ?? 0
    if (t === OsEventTypeList.CLICK_EVENT) {
      // Tap: jump back to the live screen.
      if (active) {
        active.term.scrollToBottom()
        scheduleRender(active)
      }
    } else if (t === OsEventTypeList.DOUBLE_CLICK_EVENT) {
      void enqueue(() => bridge!.shutDownPageContainer(1))
    } else if (t === OsEventTypeList.SYSTEM_EXIT_EVENT || t === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
      active?.disconnect()
    } else if (t === OsEventTypeList.FOREGROUND_ENTER_EVENT && active) {
      scheduleRender(active)
    }
  }
}

$('#disconnect').onclick = () => {
  active?.disconnect()
}

$<HTMLFormElement>('#input-form').onsubmit = (e) => {
  e.preventDefault()
  const input = $<HTMLInputElement>('#input')
  active?.term.scrollToBottom()
  active?.send(input.value + '\r')
  input.value = ''
}

for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-key]')) {
  const seq = JSON.parse(`"${btn.dataset.key}"`) as string
  btn.onclick = () => {
    active?.term.scrollToBottom()
    active?.send(seq)
  }
}

// ---------------------------------------------------------------- config UI

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function alertBox(msg: string) {
  // window.alert may be suppressed inside the host WebView; surface it in-page too.
  $('#bridge-status').textContent = msg
  try { window.alert(msg) } catch { /* ignore */ }
}

function renderHosts() {
  const list = $('#host-list')
  if (!config.hosts.length) {
    list.innerHTML = '<li class="muted">No hosts yet.</li>'
    return
  }
  list.innerHTML = config.hosts
    .map((h) => {
      const key = config.keys.find((k) => k.id === h.keyId)
      const known = config.knownHosts[hostKeyId(h)]
      return `<li data-id="${esc(h.id)}">
        <div class="title">${esc(h.label || h.host)}</div>
        <div class="muted">${esc(h.username)}@${esc(h.host)}:${h.port} · key: ${esc(key?.name ?? 'missing!')}</div>
        <div class="actions">
          <button data-act="connect">Connect</button>
          <button data-act="edit" class="secondary small">Edit</button>
          ${known ? '<button data-act="forget" class="secondary small">Forget host key</button>' : ''}
          <button data-act="delete" class="danger small">Delete</button>
        </div>
      </li>`
    })
    .join('')
}

function renderKeys() {
  const list = $('#key-list')
  list.innerHTML = config.keys.length
    ? config.keys
        .map(
          (k) => `<li data-id="${esc(k.id)}">
            <div class="title">${esc(k.name)}</div>
            <div class="muted">${esc(keyType(k.privateKey))}${k.passphrase ? ' · passphrase saved' : ''}</div>
            <div class="actions"><button data-act="delete" class="danger small">Delete</button></div>
          </li>`,
        )
        .join('')
    : '<li class="muted">No keys yet.</li>'

  $<HTMLSelectElement>('#host-form select[name=keyId]').innerHTML = config.keys
    .map((k) => `<option value="${esc(k.id)}">${esc(k.name)}</option>`)
    .join('')
}

function keyType(pem: string) {
  const m = pem.match(/-----BEGIN ([A-Z0-9 ]+)-----/)
  return m ? m[1].toLowerCase() : 'unrecognised format'
}

function renderSettings() {
  const f = $<HTMLFormElement>('#settings-form')
  ;(f.elements.namedItem('url') as HTMLInputElement).value = config.gateway.url
  ;(f.elements.namedItem('token') as HTMLInputElement).value = config.gateway.token
  ;(f.elements.namedItem('cols') as HTMLInputElement).value = String(config.term.cols)
}

$('#host-list').onclick = async (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]')
  const id = btn?.closest<HTMLElement>('li')?.dataset.id
  const host = config.hosts.find((h) => h.id === id)
  if (!btn || !host) return
  switch (btn.dataset.act) {
    case 'connect':
      connect(host)
      break
    case 'edit': {
      const f = $<HTMLFormElement>('#host-form')
      for (const [k, v] of Object.entries(host)) {
        const el = f.elements.namedItem(k) as HTMLInputElement | null
        if (el) el.value = String(v)
      }
      $<HTMLDetailsElement>('#host-details').open = true
      f.scrollIntoView({ behavior: 'smooth' })
      break
    }
    case 'forget':
      delete config.knownHosts[hostKeyId(host)]
      await store.save()
      renderHosts()
      break
    case 'delete':
      if (!confirm(`Delete host ${host.label || host.host}?`)) return
      config.hosts = config.hosts.filter((h) => h.id !== host.id)
      await store.save()
      renderHosts()
      break
  }
}

$('#key-list').onclick = async (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act=delete]')
  const id = btn?.closest<HTMLElement>('li')?.dataset.id
  if (!btn || !id) return
  const users = config.hosts.filter((h) => h.keyId === id)
  if (users.length) return alertBox(`Key is used by: ${users.map((h) => h.label || h.host).join(', ')}`)
  if (!confirm('Delete this key?')) return
  config.keys = config.keys.filter((k) => k.id !== id)
  await store.save()
  renderKeys()
}

$<HTMLFormElement>('#host-form').onsubmit = async (e) => {
  e.preventDefault()
  const f = e.target as HTMLFormElement
  const d = Object.fromEntries(new FormData(f)) as Record<string, string>
  const host: Host = {
    id: d.id || newId(),
    label: d.label.trim(),
    host: d.host.trim(),
    port: Number(d.port) || 22,
    username: d.username.trim(),
    keyId: d.keyId,
  }
  const i = config.hosts.findIndex((h) => h.id === host.id)
  if (i >= 0) config.hosts[i] = host
  else config.hosts.push(host)
  await store.save()
  f.reset()
  ;(f.elements.namedItem('id') as HTMLInputElement).value = ''
  $<HTMLDetailsElement>('#host-details').open = false
  renderHosts()
}

$<HTMLFormElement>('#key-form').onsubmit = async (e) => {
  e.preventDefault()
  const f = e.target as HTMLFormElement
  const d = Object.fromEntries(new FormData(f)) as Record<string, string>
  const privateKey = normalizePrivateKey(d.privateKey)
  if (!privateKey) {
    return alertBox('That does not look like a private key (expected "-----BEGIN ... PRIVATE KEY-----" … "-----END ... PRIVATE KEY-----").')
  }
  config.keys.push({ id: newId(), name: d.name.trim(), privateKey, passphrase: d.passphrase })
  await store.save()
  f.reset()
  renderKeys()
  renderHosts()
}

$<HTMLFormElement>('#settings-form').onsubmit = async (e) => {
  e.preventDefault()
  const d = Object.fromEntries(new FormData(e.target as HTMLFormElement)) as Record<string, string>
  config.gateway = { url: d.url.trim(), token: d.token }
  config.term.cols = Math.min(200, Math.max(20, Number(d.cols) || 60))
  await store.save()
  if (active?.state === 'connected') active.resize(config.term.cols, TERM_ROWS)
  $('#bridge-status').textContent = 'Settings saved'
}

renderKeys()
renderHosts()
renderSettings()
