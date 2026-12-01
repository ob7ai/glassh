import {
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import { getAdvW } from '@evenrealities/pretext'
import type { Terminal } from '@xterm/headless'
import { enqueue } from './bridge'

// Display geometry. The G2 firmware font is proportional (glyphs 4–17px wide)
// with a fixed 27px line height, so a terminal row maps to one display line
// and each row is clipped by pixel width so the firmware never wraps it —
// a wrapped row would push every line below it out of place.
export const SCREEN_W = 576
export const SCREEN_H = 288
const LINE_H = 27
const PAD = 4
const INNER_W = SCREEN_W - 2 * PAD
export const TERM_ROWS = Math.floor((SCREEN_H - 2 * PAD) / LINE_H) // 10
// pretext's per-glyph advance ignores kerning; keep a little slack.
const CLIP_W = INNER_W - 6

const CONTAINER_ID = 1
const CONTAINER_NAME = 'term'
const MIN_FRAME_MS = 80

const CURSOR = '▌'
const CURSOR_ON_CHAR = '¦'

/** Pixel width of a codepoint in the firmware font; 0 means no glyph. */
const advance = (ch: string) => getAdvW(ch.codePointAt(0)!) / 16

/** Replace glyphs the firmware lacks and clip to the display width. */
export function fitRow(text: string, maxPx = CLIP_W): string {
  let out = ''
  let w = 0
  for (const ch of text) {
    let c = ch
    let a = advance(c)
    if (a === 0) {
      c = '?'
      a = advance(c)
    }
    if (w + a > maxPx) break
    out += c
    w += a
  }
  return out
}

/** Extract the visible rows of a terminal, with a cursor marker on the live screen. */
export function renderTerminal(term: Terminal): string[] {
  const buf = term.buffer.active
  const atBottom = buf.viewportY === buf.baseY
  const rows: string[] = []
  for (let y = 0; y < term.rows; y++) {
    let line = buf.getLine(buf.viewportY + y)?.translateToString(true) ?? ''
    if (atBottom && y === buf.cursorY) {
      const x = buf.cursorX
      if (x >= line.length || line[x] === ' ') {
        line = line.padEnd(x, ' ')
        line = line.slice(0, x) + CURSOR + line.slice(x + 1)
      } else {
        line = line.slice(0, x) + CURSOR_ON_CHAR + line.slice(x)
      }
    }
    rows.push(fitRow(line))
  }
  // Trim trailing empty rows but keep at least one char — empty content is rejected.
  while (rows.length > 1 && rows[rows.length - 1] === '') rows.pop()
  return rows
}

export class Glasses {
  private last = ''
  private pending: string | null = null
  private pumping = false

  private bridge: EvenAppBridge | null

  constructor(bridge: EvenAppBridge | null) {
    this.bridge = bridge
  }

  async init(text: string): Promise<boolean> {
    this.last = text
    if (!this.bridge) return false
    const textObject = [
      new TextContainerProperty({
        xPosition: 0,
        yPosition: 0,
        width: SCREEN_W,
        height: SCREEN_H,
        borderWidth: 0,
        borderColor: 0,
        paddingLength: PAD,
        containerID: CONTAINER_ID,
        containerName: CONTAINER_NAME,
        content: text,
        isEventCapture: 1,
      }),
    ]
    const result = await enqueue(() =>
      this.bridge!.createStartUpPageContainer(new CreateStartUpPageContainer({ containerTotalNum: 1, textObject })),
    )
    if (result === 0) return true
    // The startup page is one-shot per app launch; after a WebView reload it
    // already exists, so rebuild it to our layout instead.
    return enqueue(() =>
      this.bridge!.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum: 1, textObject })),
    )
  }

  /** Coalescing, serialized update: only the latest frame is ever sent. */
  show(text: string) {
    if (!text) text = ' '
    this.pending = text
    if (!this.pumping) void this.pump()
  }

  private async pump() {
    this.pumping = true
    try {
      while (this.pending !== null) {
        const text = this.pending
        this.pending = null
        if (text === this.last || !this.bridge) {
          this.last = text
          continue
        }
        this.last = text
        try {
          await enqueue(() =>
            this.bridge!.textContainerUpgrade(
              new TextContainerUpgrade({
                containerID: CONTAINER_ID,
                containerName: CONTAINER_NAME,
                contentOffset: 0,
                contentLength: 0,
                content: text,
              }),
            ),
          )
        } catch (err) {
          console.warn('glasses update failed', err)
          this.last = '' // force a resend next frame
        }
        await new Promise((r) => setTimeout(r, MIN_FRAME_MS))
      }
    } finally {
      this.pumping = false
    }
  }
}
