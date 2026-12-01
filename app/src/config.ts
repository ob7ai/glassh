import type { EvenAppBridge } from '@evenrealities/even_hub_sdk'
import { enqueue } from './bridge'

export interface SshKey {
  id: string
  name: string
  privateKey: string
  passphrase: string
}

export interface Host {
  id: string
  label: string
  host: string
  port: number
  username: string
  keyId: string
}

export interface Config {
  gateway: { url: string; token: string }
  keys: SshKey[]
  hosts: Host[]
  /** "host:port" -> SHA256 fingerprint, trust-on-first-use */
  knownHosts: Record<string, string>
  term: { cols: number }
}

const STORAGE_KEY = 'glassh.config'

function defaults(): Config {
  return {
    gateway: { url: `ws://${location.hostname || 'localhost'}:8022`, token: '' },
    keys: [],
    hosts: [],
    knownHosts: {},
    term: { cols: 60 },
  }
}

/**
 * Persists config in the Even app's storage when the bridge is available,
 * falling back to the WebView's localStorage for browser-only dev.
 */
export class ConfigStore {
  config: Config = defaults()

  private bridge: EvenAppBridge | null

  constructor(bridge: EvenAppBridge | null) {
    this.bridge = bridge
  }

  async load(): Promise<Config> {
    let raw = ''
    try {
      raw = this.bridge
        ? await enqueue(() => this.bridge!.getLocalStorage(STORAGE_KEY))
        : (localStorage.getItem(STORAGE_KEY) ?? '')
    } catch (err) {
      console.warn('config load failed', err)
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<Config>
        const d = defaults()
        this.config = {
          ...d,
          ...parsed,
          gateway: { ...d.gateway, ...parsed.gateway },
          term: { ...d.term, ...parsed.term },
        }
      } catch (err) {
        console.warn('config parse failed', err)
      }
    }
    return this.config
  }

  async save(): Promise<void> {
    const raw = JSON.stringify(this.config)
    if (this.bridge) await enqueue(() => this.bridge!.setLocalStorage(STORAGE_KEY, raw))
    else localStorage.setItem(STORAGE_KEY, raw)
  }
}

/**
 * Repair a pasted private key: phone keyboards turn "--" into em dashes and
 * paste paths can collapse newlines, both of which break PEM parsing.
 * Returns null when no key block is found.
 */
export function normalizePrivateKey(input: string): string | null {
  const s = input.replace(/—/g, '--').replace(/–/g, '-').replace(/\r/g, '')
  const m = s.match(/-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----([\s\S]*?)-----END \1-----/)
  if (!m) return null
  const [, label, body] = m
  // Legacy encrypted PEM carries "Proc-Type:"/"DEK-Info:" headers; leave it as pasted.
  if (body.includes(':')) return `-----BEGIN ${label}-----${body}-----END ${label}-----\n`
  const b64 = body.replace(/\s+/g, '')
  return `-----BEGIN ${label}-----\n${b64.match(/.{1,70}/g)!.join('\n')}\n-----END ${label}-----\n`
}

export const newId =() => Math.random().toString(36).slice(2, 10)
export const hostKeyId = (h: Pick<Host, 'host' | 'port'>) => `${h.host}:${h.port}`
