import { Terminal } from '@xterm/headless'
import type { Host, SshKey } from './config'

export type SessionState = 'connecting' | 'connected' | 'closed' | 'error'

export interface SessionOptions {
  host: Host
  key: SshKey
  gatewayUrl: string
  gatewayToken: string
  cols: number
  rows: number
  /** Decide whether to trust the server's host key. */
  verifyHostKey: (fingerprint: string) => Promise<boolean>
}

/**
 * One SSH session: a WebSocket to the gateway plus a headless xterm that
 * interprets the PTY byte stream into a screen buffer we can render.
 */
export class Session {
  readonly term: Terminal
  state: SessionState = 'connecting'
  message = ''
  private ws: WebSocket | null = null
  private listeners = new Set<() => void>()

  readonly opts: SessionOptions

  constructor(opts: SessionOptions) {
    this.opts = opts
    this.term = new Terminal({
      cols: opts.cols,
      rows: opts.rows,
      scrollback: 1000,
      allowProposedApi: true,
    })
    // Terminal-generated replies (cursor position reports, DA, etc.) go back to the server.
    this.term.onData((d) => this.send(d))
    this.term.onWriteParsed(() => this.emit())
  }

  get title() {
    const { label, username, host } = this.opts.host
    return label || `${username}@${host}`
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  connect() {
    const { host, key, gatewayUrl, gatewayToken, cols, rows } = this.opts
    const ws = new WebSocket(gatewayUrl)
    ws.binaryType = 'arraybuffer'
    this.ws = ws

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'connect',
          token: gatewayToken || undefined,
          host: host.host,
          port: host.port,
          username: host.username,
          privateKey: key.privateKey,
          passphrase: key.passphrase || undefined,
          cols,
          rows,
        }),
      )
    }

    ws.onmessage = async (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        this.term.write(new Uint8Array(ev.data))
        return
      }
      const msg = JSON.parse(ev.data as string)
      if (msg.type === 'hostkey') {
        const accept = await this.opts.verifyHostKey(msg.fingerprint)
        ws.send(JSON.stringify({ type: 'hostkey-reply', accept }))
        if (!accept) this.setState('error', `host key rejected (${msg.fingerprint})`)
      } else if (msg.type === 'status') {
        // Keep the first error message; the trailing 'closed' adds nothing.
        if (this.state === 'error' && msg.state === 'closed') return
        this.setState(msg.state, msg.message ?? '')
      }
    }

    ws.onerror = () => this.setState('error', `cannot reach gateway at ${gatewayUrl}`)
    ws.onclose = () => {
      if (this.state === 'connecting' || this.state === 'connected') this.setState('closed', 'connection closed')
    }
  }

  send(data: string) {
    if (this.state === 'connected' && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'input', data }))
    }
  }

  resize(cols: number, rows: number) {
    this.term.resize(cols, rows)
    this.ws?.send(JSON.stringify({ type: 'resize', cols, rows }))
  }

  disconnect() {
    this.ws?.close()
    if (this.state !== 'error') this.setState('closed', 'disconnected')
  }

  private setState(state: SessionState, message: string) {
    this.state = state
    this.message = message
    this.emit()
  }

  private emit() {
    for (const fn of this.listeners) fn()
  }
}
