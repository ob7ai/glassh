// GLASSH gateway — bridges a WebSocket from the Even Hub WebView to an SSH server.
//
// The Even Hub app runs inside a WebView, which cannot open raw TCP sockets,
// so SSH happens here. The private key is sent by the app per-connection and
// held only in memory for the life of that SSH session — it is never logged
// or written to disk.
//
// Protocol (all client->gateway messages are JSON text frames):
//   -> {type:'connect', host, port, username, privateKey, passphrase?, cols, rows, token?}
//   <- {type:'hostkey', algo, fingerprint}         gateway asks the app to verify
//   -> {type:'hostkey-reply', accept: boolean}
//   <- {type:'status', state:'connected'|'closed'|'error', message?}
//   -> {type:'input', data}                        keystrokes (utf-8 string)
//   -> {type:'resize', cols, rows}
//   <- binary frames                               raw PTY output bytes

import { createHash } from 'node:crypto'
import { WebSocketServer } from 'ws'
import ssh2 from 'ssh2'

const { Client } = ssh2

const PORT = Number(process.env.GLASSH_PORT ?? 8022)
const HOST = process.env.GLASSH_BIND ?? '0.0.0.0'
const TOKEN = process.env.GLASSH_TOKEN ?? ''
const HOSTKEY_TIMEOUT_MS = 30_000

const wss = new WebSocketServer({ host: HOST, port: PORT, maxPayload: 1 << 20 })
console.log(`[glassh-gateway] listening on ws://${HOST}:${PORT}${TOKEN ? ' (token required)' : ''}`)
if (!TOKEN) console.warn('[glassh-gateway] WARNING: GLASSH_TOKEN not set — anyone who can reach this port can use it as an SSH jump host')

wss.on('connection', (ws, req) => {
  const peer = req.socket.remoteAddress
  let ssh = null
  let stream = null
  let pendingHostKey = null

  const send = (obj) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(obj))
  const status = (state, message) => send({ type: 'status', state, message })
  const close = () => {
    stream?.end()
    ssh?.end()
    if (ws.readyState === ws.OPEN) ws.close()
  }

  ws.on('message', (raw, isBinary) => {
    if (isBinary) return
    let msg
    try { msg = JSON.parse(raw.toString()) } catch { return }

    switch (msg.type) {
      case 'connect':
        if (ssh) return
        if (TOKEN && msg.token !== TOKEN) {
          status('error', 'gateway: bad token')
          return close()
        }
        ssh = openSsh(msg)
        break
      case 'hostkey-reply':
        pendingHostKey?.(msg.accept === true)
        pendingHostKey = null
        break
      case 'input':
        if (typeof msg.data === 'string') stream?.write(msg.data)
        break
      case 'resize':
        stream?.setWindow(clamp(msg.rows, 1, 500), clamp(msg.cols, 1, 500), 0, 0)
        break
    }
  })

  ws.on('close', () => {
    pendingHostKey?.(false)
    stream?.end()
    ssh?.end()
  })

  function openSsh(opts) {
    const conn = new Client()
    const target = `${opts.username}@${opts.host}:${opts.port ?? 22}`
    console.log(`[glassh-gateway] ${peer} -> ${target}`)

    conn.on('ready', () => {
      conn.shell(
        { term: 'xterm-256color', cols: clamp(opts.cols, 1, 500), rows: clamp(opts.rows, 1, 500) },
        (err, s) => {
          if (err) {
            status('error', `shell: ${err.message}`)
            return close()
          }
          stream = s
          status('connected')
          s.on('data', (d) => ws.readyState === ws.OPEN && ws.send(d, { binary: true }))
          s.stderr.on('data', (d) => ws.readyState === ws.OPEN && ws.send(d, { binary: true }))
          s.on('close', () => {
            status('closed', 'session ended')
            close()
          })
        },
      )
    })
    conn.on('error', (err) => {
      console.log(`[glassh-gateway] ${target} error: ${err.message}`)
      status('error', err.message)
      close()
    })
    conn.on('close', () => close())

    try {
      conn.connect({
        host: opts.host,
        port: Number(opts.port ?? 22),
        username: opts.username,
        privateKey: opts.privateKey,
        passphrase: opts.passphrase || undefined,
        readyTimeout: 20_000,
        keepaliveInterval: 15_000,
        // Defer the trust decision to the app, which stores known host keys (TOFU).
        hostVerifier: (key, verify) => {
          const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
          const timer = setTimeout(() => { pendingHostKey = null; verify(false) }, HOSTKEY_TIMEOUT_MS)
          pendingHostKey = (ok) => { clearTimeout(timer); verify(ok) }
          send({ type: 'hostkey', fingerprint })
        },
      })
    } catch (err) {
      // ssh2 throws synchronously for unparseable keys / bad passphrases.
      status('error', err.message)
      close()
    }
    return conn
  }
})

function clamp(n, lo, hi) {
  n = Number(n)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : lo
}
