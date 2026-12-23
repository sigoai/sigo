<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Home page (WebHome)

- Source: [WebHome.dc.html](../WebHome.dc.html)
- Source hash: `sha256:d94a8eee7810a994`
- Page title: Sigo: AI workbench for coding agents
- Group: Desktop / Web
- Preview size: 1440 × 4760
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `visitor` | enum | mac / other | "mac" |
| `layout` | data | — | — |
| `store` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| visitor=mac / other | web | not-started | 0 |

State screenshots (run `pnpm design:render WebHome` into `docs/design/export/WebHome/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| visitor=mac | dark | `WebHome/visitor-mac.dark.png` |
| visitor=mac | light | `WebHome/visitor-mac.light.png` |
| visitor=other | dark | `WebHome/visitor-other.dark.png` |
| visitor=other | light | `WebHome/visitor-other.light.png` |

## Shared components

- **BrandField** (shape=galaxy, w={{fieldW}}, h={{fieldH}}, band={{band}}, frame=none)
- **BrandMark** (paint=mono, size=24, frame=none)
- **MainOverview** (theme=dark, mode=auto)
- **IOSLockScreen** (scene=terminal)
- **DeskHome** (theme=dark, state=needsYou)
- **RequestCard** (platform=desk, theme={{theme}}, request-mode=options)
- **BrandField** (shape=mark, w={{fieldW}}, h={{markH}}, cx={{markCx}}, frame=none)

## Token

`--elevation-composer`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-active`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-ground`, `--surface-popover`, `--surface-terminal`, `--syntax-function`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - section
    - component **BrandField**
    - header
      - a aria-label=“Sigo home”
        - component **BrandMark**
        - “SIGO”
      - nav aria-label=“Site”
        - if `{{isWide}}`
          - a “How it works”
          - a “Add a computer”
          - a “Security”
          - a “GitHub”
        - a “Sign in”
        - if `{{navDownload}}`
          - a “Download”
    - p “AI workbench for coding agents”
    - h1
      - “Run agents on”
      - “your computers.”
      - “Answer them”
      - “from anywhere.”
    - p “Sigo runs Claude Code, Codex and any other coding agent in real terminals on computers you own. When one needs you, answer from your Mac or your phone.”
    - a
      - if `{{primaryDownload}}`
        - svg
      - “{{primaryLabel}}”
    - a “{{secondaryLabel}}”
    - p “{{ctaNote}}”
    - div role=“img” aria-label=“{{stageLabel}}”
      - if `{{isWide}}`
        - component **MainOverview**
      - component **IOSLockScreen**
  - ul aria-label=“Agents”
    - li “Unmodified, in real terminals”
    - li “/”
    - li “Claude Code”
    - li “/”
    - li “Codex”
    - li “/”
    - li “Antigravity”
    - li “/”
    - li “Anything that runs in a terminal”
  - section
    - component **DeskHome**
    - p “How it works”
    - h2
      - “Hand it off.”
      - “Answer when called.”
    - p “Sigo turns around the one thing that waits for you. Everything else keeps running.”
    - ul aria-label=“Across your computers right now”
      - li
        - “2”
        - “Needs you”
      - li
        - “3”
        - “In progress”
      - li
        - “4”
        - “Done today”
  - article
    - p “01”
    - h3 “Hand it off”
    - p “Say what you want, where it runs and who does it. One message starts the agent.”
    - div role=“img” aria-label=“The message field on Home, aimed at the Space sigo on MacBook Pro”
      - p “Fix the failing check on main”
      - svg
      - “sigo”
      - “MacBook Pro”
      - “Claude Code”
      - svg
      - ul
        - li “Fix the failing check”
        - li “Explain this repo to me”
        - li “Try it with three agents”
  - article
    - p “02”
    - h3 “It runs on your computers”
    - p “A laptop, a desktop, a remote machine. Agents keep working in real terminals while you do something else.”
    - ul role=“img” aria-label=“Three computers, each with the agent that works on it now”
      - each `{{trays}}` as `t`
        - li
          - svg
          - “{{t.computer}}”
          - “{{t.status}}”
          - “{{t.title}}”
          - code “{{t.line}}”
  - article
    - p “03”
    - h3 “Answer when called”
    - p “One question, one short answer. Press a key on your Mac or tap the notification on your phone.”
    - div role=“img” aria-label=“An agent asks a question with three short answers”
      - “SIGO-13 wrap-up”
      - “sigo · MacBook Pro”
      - “Needs you · 4 min”
      - component **RequestCard**
  - article
    - p “04”
    - h3 “Look at the result”
    - p “Keep it, ask for more, or have it explained. Then on to the next one, until nothing waits.”
    - div role=“img” aria-label=“A finished agent with its result and the two next steps”
      - “Review MR 769”
      - “edgex-web”
      - “Done · 5 min”
      - p “3 suggestions, 1 blocking: the session expiry is checked after the token refresh.”
      - “Open a pull request”
      - “Explain it to me”
  - section
    - p “Add a computer”
    - h2
      - “Any machine becomes”
      - “one of yours.”
    - p “Put the sigo command on a Mac or a Linux machine and link it to your account. It shows up on your phone, with every terminal that runs on it.”
    - pre aria-label=“Four commands that add a computer”
      - “# sign in to your account”
      - “$”
      - “sigo”
      - “login”
      - “# link this computer to it”
      - “$”
      - “sigo”
      - “computer link”
      - “# keep it reachable”
      - “$”
      - “sigo”
      - “daemon run”
      - “# check the link”
      - “$”
      - “sigo”
      - “status”
  - section
    - p “Security”
    - h2
      - “Your computers.”
      - “Your code.”
    - p “Sigo is the window, not the host. Agents and checkouts stay on your machines.”
    - each `{{facts}}` as `f`
      - article
        - svg
        - h3 “{{f.title}}”
        - p “{{f.text}}”
  - section
    - component **BrandField**
    - h2
      - “Hand off”
      - “the first one.”
    - a “{{primaryLabel}}”
    - ul
      - each `{{stores}}` as `s`
        - li
          - a “{{s.label}}”
    - p “{{ctaNote}}”
- footer
  - “SIGO”
  - ul
    - li
      - a “GitHub”
    - li
      - a “Self-host”
    - li
      - a “Apache-2.0”
    - li
      - a “Sign in”

## Copy

### Template

- “Sigo home”
- “SIGO”
- “Site”
- “How it works”
- “Add a computer”
- “Security”
- “GitHub”
- “Sign in”
- “Download”
- “AI workbench for coding agents”
- “Run agents on”
- “your computers.”
- “Answer them”
- “from anywhere.”
- “Sigo runs Claude Code, Codex and any other coding agent in real terminals on computers you own. When one needs you, answer from your Mac or your phone.”
- “Agents”
- “Unmodified, in real terminals”
- “/”
- “Claude Code”
- “Codex”
- “Antigravity”
- “Anything that runs in a terminal”
- “Hand it off.”
- “Answer when called.”
- “Sigo turns around the one thing that waits for you. Everything else keeps running.”
- “Across your computers right now”
- “2”
- “Needs you”
- “3”
- “In progress”
- “4”
- “Done today”
- “01”
- “Hand it off”
- “Say what you want, where it runs and who does it. One message starts the agent.”
- “The message field on Home, aimed at the Space sigo on MacBook Pro”
- “Fix the failing check on main”
- “sigo”
- “MacBook Pro”
- “Fix the failing check”
- “Explain this repo to me”
- “Try it with three agents”
- “02”
- “It runs on your computers”
- “A laptop, a desktop, a remote machine. Agents keep working in real terminals while you do something else.”
- “Three computers, each with the agent that works on it now”
- “03”
- “Answer when called”
- “One question, one short answer. Press a key on your Mac or tap the notification on your phone.”
- “An agent asks a question with three short answers”
- “SIGO-13 wrap-up”
- “sigo · MacBook Pro”
- “Needs you · 4 min”
- “04”
- “Look at the result”
- “Keep it, ask for more, or have it explained. Then on to the next one, until nothing waits.”
- “A finished agent with its result and the two next steps”
- “Review MR 769”
- “edgex-web”
- “Done · 5 min”
- “3 suggestions, 1 blocking: the session expiry is checked after the token refresh.”
- “Open a pull request”
- “Explain it to me”
- “Any machine becomes”
- “one of yours.”
- “Put the sigo command on a Mac or a Linux machine and link it to your account. It shows up on your phone, with every terminal that runs on it.”
- “Four commands that add a computer”
- “# sign in to your account”
- “$”
- “login”
- “# link this computer to it”
- “computer link”
- “# keep it reachable”
- “daemon run”
- “# check the link”
- “status”
- “Your computers.”
- “Your code.”
- “Sigo is the window, not the host. Agents and checkouts stay on your machines.”
- “Hand off”
- “the first one.”
- “Self-host”
- “Apache-2.0”

### Script (default data and state-switched copy)

- “https://apps.apple.com/app/id6845472106”
- “Android”
- “https://play.google.com/store/apps/details?id=sh.sigo.app”
- “Mac”
- “GitHub”
- “https://github.com/sigoai/sigo”
- “Get Sigo for”
- “See how it works”
- “Sigo Desktop is for Mac. Open sigo.sh on your Mac to download it.”
- “Download for Mac”
- “Get the phone app”
- “For Mac with Apple Silicon. Also on iPhone and Android.”
- “Add a Linux computer”
- “Sigo Desktop is for Mac with Apple Silicon. On Linux, the sigo command adds a computer you can open from your phone.”
- “M3 4h10v6.5H3zM1.5 12.5h13”
- “M2 6h12v4.5H2zM4.5 8.25h.01”
- “M2.5 3.5h11V7h-11zM2.5 9h11v3.5h-11zM4.75 5.25h.01M4.75 10.75h.01”
- “A phone lock screen where an agent asks a question with two answers”
- “The Sigo workbench with seven terminals, and a phone lock screen where one of the agents asks a question”
- “MacBook Pro”
- “SIGO-13 wrap-up”
- “? Mark them as "unverified items" and advance to done?”
- “Needs you · 4 min”
- “Mac mini”
- “Sentry on-call”
- “Tracing checkout error 8F21”
- “In progress · 6 min”
- “Metrics API”
- “cargo test --package api”
- “In progress · 23 min”
- “M2.5 3.5h11v9h-11zM5 6.5 7 8l-2 1.5M8.5 10H11”
- “Real terminals”
- “Agents run unmodified in real terminals. If it runs in a terminal, it runs in Sigo.”
- “Computers you own”
- “Agents work in your own checkouts, on a laptop, a desktop or a remote machine.”
- “M3.5 7.5h9v6h-9zM5.5 7.5v-2a2.5 2.5 0 0 1 5 0v2”
- “End-to-end encrypted”
- “Terminal content is encrypted between your devices. The relay forwards it and cannot read it.”
- “M5 2.5h6v11H5zM7.3 11.5h1.4”
- “Devices you can revoke”
- “Every phone and computer signs in as its own device. Revoke one and its sessions close at once.”
- “Self-host”
- “Run the account service and the relay yourself, and point the apps at them.”
- “M6 4.5 2.5 8 6 11.5M10 4.5 13.5 8 10 11.5”
- “Open source”
- “Apache-2.0. Read it, build it, send a pull request.”
