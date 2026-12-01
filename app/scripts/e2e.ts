// Headless end-to-end check: gateway + sshd + xterm + glasses renderer, no WebView.
// Usage: npx tsx scripts/e2e.ts <gatewayUrl> <token> <host> <port> <user> <keyfile>
import { readFileSync } from 'node:fs'
import { WebSocket } from 'ws'
import xterm from '@xterm/headless'
const { Terminal } = xterm
import { renderTerminal, TERM_ROWS } from '../src/glasses'

const [url, token, host, port, username, keyfile] = process.argv.slice(2)
const term = new Terminal({ cols: 60, rows: TERM_ROWS, allowProposedApi: true })
const ws = new WebSocket(url)
const send = (o: object) => ws.send(JSON.stringify(o))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

term.onData((d) => send({ type: 'input', data: d }))

ws.on('open', () =>
  send({ type: 'connect', token, host, port: Number(port), username, privateKey: readFileSync(keyfile, 'utf8'), cols: 60, rows: TERM_ROWS }),
)
ws.on('message', async (data, isBinary) => {
  if (isBinary) return term.write(new Uint8Array(data as Buffer))
  const msg = JSON.parse(String(data))
  console.log('<-', JSON.stringify(msg))
  if (msg.type === 'hostkey') send({ type: 'hostkey-reply', accept: true })
  if (msg.type === 'status' && msg.state === 'connected') {
    await sleep(800)
    send({ type: 'input', data: 'export PS1="\\u@glassh:\\W\\$ "; clear; tput cols; tput lines; ls -la /etc | head -5\r' })
    await sleep(1200)
    dump('after ls')
    send({ type: 'input', data: 'seq 1 40\r' })
    await sleep(800)
    dump('after seq (live)')
    term.scrollLines(-8)
    dump('scrolled back 8')
    term.scrollToBottom()
    send({ type: 'input', data: 'exit\r' })
  }
  if (msg.type === 'status' && msg.state !== 'connected') {
    ws.close()
  }
})
ws.on('close', () => process.exit(0))

function dump(label: string) {
  const rows = renderTerminal(term)
  const text = rows.join('\n')
  console.log(`---- glasses frame: ${label} (${text.length} chars, ${rows.length} rows)`)
  console.log(text.split('\n').map((l) => '|' + l).join('\n'))
}
