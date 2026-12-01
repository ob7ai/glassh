# GLASSH — Glasses Live Access Secure SHell

An SSH client for Even Realities G2. Save hosts and keys in the Even app (Even Hub), connect, and the remote terminal is shown on the glasses.

## Architecture

```
 Even app (phone)                                   your network
┌───────────────────────────────┐   WebSocket   ┌──────────────────┐   SSH   ┌────────────┐
│ app/  (Even Hub WebView)      │ ───────────▶  │ gateway/         │ ──────▶ │ ssh server │
│  • host / key / settings UI   │ ◀───────────  │  ws ⇄ ssh2 PTY   │ ◀────── │            │
│  • xterm headless emulator    │   PTY bytes   └──────────────────┘         └────────────┘
│  • renders rows → glasses     │
└──────────────┬────────────────┘
               │ BLE (Even Hub SDK)
          ┌────▼─────┐
          │ G2 glasses│  10 rows, full-screen text container
          └──────────┘
```

**Why a gateway?** Even Hub apps run in a WebView, which cannot open raw TCP sockets, so the SSH protocol runs in a small Node service you host yourself. It's also where the local Whisper speech-to-text will plug in later.

**Rendering.** The G2 firmware font is proportional (glyphs are 4–17 px wide) and has no monospace mode. Each terminal row maps to one 27 px display line (10 rows on the 576×288 screen). Rows are clipped by pixel width (`@evenrealities/pretext`) so the firmware never wraps them, and glyphs the firmware lacks are replaced with `?`. Updates go through `textContainerUpgrade` (no flicker), are coalesced to the latest frame, and are sent at most once every 80 ms. Column alignment in tabular output (`ls -l`, `top`) won't line up because of the font.

## Running it (phase 1)

### 1. Gateway (on a machine that can reach your SSH hosts)

```bash
cd gateway
npm install
GLASSH_TOKEN=$(openssl rand -hex 16) npm start     # prints ws://0.0.0.0:8022
```

| env | default | |
|---|---|---|
| `GLASSH_PORT` | `8022` | listen port |
| `GLASSH_BIND` | `0.0.0.0` | listen address |
| `GLASSH_TOKEN` | *(empty)* | shared secret the app must send — **set this**, or anyone on your network can use the gateway as an SSH jump host |

### 2. App

```bash
cd app
npm install
npm run dev -- --host 0.0.0.0                       # http://<lan-ip>:5173
npx evenhub qr --url http://<lan-ip>:5173           # scan from the Even app to sideload
```

Simulator (no glasses): `npx evenhub-simulator http://localhost:5173`

### 3. In the Even app

1. **Settings** → set the gateway URL (`ws://<gateway-ip>:8022`) and token → Save.
2. **Keys** → Add private key → paste an OpenSSH/PEM private key (+ passphrase if any). Pasted keys are repaired automatically: newlines that got collapsed are restored, and the em-dashes that phone keyboards substitute for `--` are converted back.
3. **Hosts** → Add host → address, port, user, key → Save → **Connect**.
4. On the first connection, compare the shown fingerprint with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server, then trust it. Known host keys are pinned; if a key changes, GLASSH refuses to connect until you use **Forget host key**.

### Glasses controls

| gesture | action |
|---|---|
| swipe up / down | page back / forward through scrollback |
| tap | jump back to the live screen |
| double-tap | exit dialog |

Input in phase 1 comes from the command box and key buttons (Enter, Tab, Esc, ^C, ^D, arrows) in the Even app.

## Security notes

- Private keys and passphrases are stored as plaintext JSON in the Even app's app storage (`setLocalStorage`).
- For each connection the key is sent to the gateway, which keeps it in memory only and never logs it or writes it to disk. The app → gateway link is `ws://`, so keep the gateway on a trusted LAN or VPN (e.g. Tailscale), or put it behind TLS (`wss://`).
- Host keys are verified in the app (trust on first use, pinned after that). The gateway doesn't trust any host key on its own.

## Testing

```bash
# headless end-to-end: gateway + any sshd, prints the frames the glasses would show
cd app && npx tsx scripts/e2e.ts ws://127.0.0.1:8022 <token> <host> <port> <user> <private-key-file>
```

## Roadmap

- [x] **Phase 1:** name, gateway, key-based SSH, host/key config in the Even app, remote TTY on the glasses
- [ ] Multiple concurrent sessions + switching from the Even app (and maybe from the glasses)
- [ ] Better typing: a raw keystroke mode, a Ctrl/Alt modifier bar, snippets
- [ ] Voice input via a local Whisper server (opt-in setting; audio from the glasses or phone mic)
- [ ] Generate a keypair in the app and copy the public key
- [ ] Display: optional image-based monospace rendering for TUIs, status line, font-width tuning
- [ ] Gateway hardening: TLS, per-device tokens, host allowlist
