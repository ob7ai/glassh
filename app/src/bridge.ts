import { waitForEvenAppBridge, type EvenAppBridge } from '@evenrealities/even_hub_sdk'

// All bridge calls share one BLE link; concurrent render + storage calls can
// wedge it, so everything goes through this queue with a per-call timeout.
let tail: Promise<unknown> = Promise.resolve()

export function enqueue<T>(fn: () => Promise<T>, timeoutMs = 5000): Promise<T> {
  const run = () =>
    Promise.race([
      fn(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('bridge timeout')), timeoutMs)),
    ])
  const p = tail.then(run, run)
  tail = p.catch(() => undefined)
  return p
}

/** Resolves to the bridge, or null when running in a plain browser (dev without the Even app). */
export async function getBridge(timeoutMs = 3000): Promise<EvenAppBridge | null> {
  return Promise.race([
    waitForEvenAppBridge(),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ])
}
