<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer sample page (ExplainerPage)

- Source: [ExplainerPage.dc.html](../ExplainerPage.dc.html)
- Source hash: `sha256:c6291c7591bc6a84`
- Page title: Component - Explainer page content
- Group: Desktop / Web
- Preview size: 1152 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `sample` | enum | terminal / sign-in / build / plan / retry / route / refund / checkout | "terminal" |
| `paper` | data | — | — |
| `mark` | data | — | — |
| `revised` | data | — | — |
| `diff` | data | — | — |
| `finding` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| sample=terminal / sign-in / build / plan / retry / route / refund / checkout | web | not-started | 0 |

State screenshots (run `pnpm design:render ExplainerPage` into `docs/design/export/ExplainerPage/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| sample=terminal | dark | `ExplainerPage/sample-terminal.dark.png` |
| sample=terminal | light | `ExplainerPage/sample-terminal.light.png` |
| sample=sign-in | dark | `ExplainerPage/sample-sign-in.dark.png` |
| sample=sign-in | light | `ExplainerPage/sample-sign-in.light.png` |
| sample=build | dark | `ExplainerPage/sample-build.dark.png` |
| sample=build | light | `ExplainerPage/sample-build.light.png` |
| sample=plan | dark | `ExplainerPage/sample-plan.dark.png` |
| sample=plan | light | `ExplainerPage/sample-plan.light.png` |
| sample=retry | dark | `ExplainerPage/sample-retry.dark.png` |
| sample=retry | light | `ExplainerPage/sample-retry.light.png` |
| sample=route | dark | `ExplainerPage/sample-route.dark.png` |
| sample=route | light | `ExplainerPage/sample-route.light.png` |
| sample=refund | dark | `ExplainerPage/sample-refund.dark.png` |
| sample=refund | light | `ExplainerPage/sample-refund.light.png` |
| sample=checkout | dark | `ExplainerPage/sample-checkout.dark.png` |
| sample=checkout | light | `ExplainerPage/sample-checkout.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--fg`, `--fg-bot-1`, `--fg-bot-2`, `--fg-bot-3`, `--fg-bot-4`, `--fg-muted`, `--fg-subtle`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-strong`, `--font-mono`, `--font-sans`, `--ink`, `--ink-dim`, `--line`, `--line-control`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-active`, `--status-active-dim`, `--status-attention`, `--status-attention-dim`, `--surface-canvas`, `--syntax-comment`, `--syntax-function`, `--syntax-keyword`, `--syntax-number`, `--syntax-plain`, `--syntax-string`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- article aria-label=“{{title}}”
  - if `{{isTerminal}}`
    - nav aria-label=“On this page”
      - ol
        - li “One keystroke”
        - li “Who sets the size”
        - li “When it drops”
        - li “In the code”
    - “ARCHITECTURE”
    - h1 “How a terminal reaches your phone”
    - p “Your agent keeps running on your Mac. The phone is a second screen onto the same terminal, not a copy of it. Closing the app changes nothing for the agent.”
    - h2 “The path of one keystroke”
    - p “A key you press on the phone crosses three processes before the agent sees it. The reply takes the same path back.”
    - svg role=“img” aria-label=“A keystroke travels from iPhone to Relay to Host daemon to herdr-core and the screen update returns”
    - “About 40 ms round trip on the same Wi-Fi. The Relay forwards bytes it cannot open.”
    - figure aria-label=“The four stops of a keystroke”
      - “1”
      - “iPhone”
      - “Draws the screen”
      - “sealed key”
      - “2”
      - “Relay”
      - “Cannot read it”
      - “sealed key”
      - “3”
      - “Host daemon”
      - “Checks the device”
      - “write("y")”
      - “4”
      - “herdr-core”
      - “Owns the terminal”
      - “changed cells”
    - h2 “Who sets the size”
    - p
      - “A terminal has one size, shared by every screen that shows it.”
      - mark
        - “Only one device”
        - mark “controls the terminal”
        - “at a time”
      - “, and that device decides how many columns it has. Everyone else sees the same cells, scaled to fit.”
    - if `{{diff}}` “Taking control always resizes the terminal.”
    - if `{{revised}}`
      - p
        - mark “Taking control from a phone resizes the terminal to about 48 columns. Your Mac gets its width back as soon as you type there.”
    - section
      - h3 “In control”
      - p “Types, scrolls and sets the columns. Typing on any device takes control.”
    - section
      - h3 “Observing”
      - p “Sees every change live. Never resizes the terminal by looking at it.”
    - h2 “When the connection drops”
    - p “The agent does not notice. What you see depends on which link broke.”
    - table
      - “What broke”
      - “What you see”
      - “What happens next”
      - “Phone loses signal”
      - “The last screen, marked as stale”
      - “Reconnects and redraws only what changed”
      - mark “Mac goes to sleep”
      - “Computer offline”
      - “Resumes where it stopped when the Mac wakes”
      - “App is closed”
      - “Nothing”
      - “The agent keeps working and can still notify you”
    - h2 “In the code”
    - pre
      - “// A viewer can look without changing the size.”
      - “const”
      - “view =”
      - “await”
      - “core.”
      - “attach”
      - “(terminal, { mode:”
      - “"observe"”
      - “});”
      - if `{{hasSecret}}`
        - “const”
        - “relay =”
        - “connect”
        - “({ token:”
        - mark “"rly_live_••••••••••••4f2a"”
        - “});”
      - if `{{hasHost}}`
        - “const”
        - “relay =”
        - “connect”
        - “(”
        - mark “"wss://relay-02.corp.internal"”
        - “);”
      - “// The first key takes control and sends this screen's size.”
      - “view.”
      - “onKey”
      - “(”
      - “async”
      - “(key) => {”
      - “await”
      - “view.”
      - “takeControl”
      - “({ cols:”
      - “48”
      - “, rows:”
      - “30”
      - “});”
      - “await”
      - “view.”
      - “write”
      - “(key); });”
  - if `{{isSignIn}}`
    - “SECURITY”
    - h1 “What happens when you sign in”
    - p “Signing in proves who you are. It does not let a new device type into your terminals. That takes a second, separate yes.”
    - svg role=“img” aria-label=“Sign-in and device trust are two separate gates”
  - if `{{isBuild}}`
    - “INVESTIGATION”
    - h1 “Why the build takes 9 minutes”
    - p “Two thirds of the time goes to one step that runs twice. Nothing else is worth fixing first.”
    - svg role=“img” aria-label=“Build steps by duration: type check 3.1 and 2.9 minutes, bundle 1.4, tests 1.1, install 0.5”
  - if `{{isPlan}}`
    - “PLAN”
    - h1 “Moving the Host daemon to Rust”
    - p “Five steps, each one shippable. Old and new run side by side until the last, so any step can be undone.”
    - svg role=“img” aria-label=“Migration timeline over six weeks”
  - if `{{isRetry}}`
    - “BEHAVIOR”
    - h1 “Why a card is never charged twice”
    - p “A timeout does not mean the charge failed. Every retry carries the same key, so the bank can tell it is the same request.”
    - svg role=“img” aria-label=“A timed out charge is retried with the same key and returns the first result”
  - if `{{isRoute}}`
    - “DECISION”
    - h1 “Which agent answers your question”
    - p “The agent that wrote the page is the best one to ask. When it is gone, a new one starts with its notes.”
    - svg role=“img” aria-label=“Decision tree from question to original conversation, resumed conversation or new agent”
  - if `{{isRefund}}`
    - “FLOW”
    - h1 “How a refund reaches the card”
    - p “We send it in seconds. The bank shows it in three to five days. Most questions to support fall in between.”
    - svg role=“img” aria-label=“Refund timeline: requested, sent, accepted, visible on the card”
  - if `{{isCheckout}}`
    - “COMPARISON”
    - h1 “Checkout before and after”
    - p “Seven screens became three. The two that went away asked for things we already knew.”
    - svg role=“img” aria-label=“Seven checkout screens before, three after”

## Copy

### Template

- “On this page”
- “One keystroke”
- “Who sets the size”
- “When it drops”
- “In the code”
- “ARCHITECTURE”
- “How a terminal reaches your phone”
- “Your agent keeps running on your Mac. The phone is a second screen onto the same terminal, not a copy of it. Closing the app changes nothing for the agent.”
- “The path of one keystroke”
- “A key you press on the phone crosses three processes before the agent sees it. The reply takes the same path back.”
- “A keystroke travels from iPhone to Relay to Host daemon to herdr-core and the screen update returns”
- “iPhone”
- “Draws the screen”
- “Relay”
- “Cannot read it”
- “Host daemon”
- “Checks the device”
- “herdr-core”
- “Owns the terminal”
- “sealed key”
- “write("y")”
- “Agent handles it”
- “changed cells”
- “sealed frame”
- “About 40 ms round trip on the same Wi-Fi. The Relay forwards bytes it cannot open.”
- “The four stops of a keystroke”
- “1”
- “2”
- “3”
- “4”
- “A terminal has one size, shared by every screen that shows it.”
- “Only one device”
- “controls the terminal”
- “at a time”
- “, and that device decides how many columns it has. Everyone else sees the same cells, scaled to fit.”
- “Taking control always resizes the terminal.”
- “Taking control from a phone resizes the terminal to about 48 columns. Your Mac gets its width back as soon as you type there.”
- “In control”
- “Types, scrolls and sets the columns. Typing on any device takes control.”
- “Observing”
- “Sees every change live. Never resizes the terminal by looking at it.”
- “When the connection drops”
- “The agent does not notice. What you see depends on which link broke.”
- “What broke”
- “What you see”
- “What happens next”
- “Phone loses signal”
- “The last screen, marked as stale”
- “Reconnects and redraws only what changed”
- “Mac goes to sleep”
- “Computer offline”
- “Resumes where it stopped when the Mac wakes”
- “App is closed”
- “Nothing”
- “The agent keeps working and can still notify you”
- “// A viewer can look without changing the size.”
- “const”
- “view =”
- “await”
- “core.”
- “attach”
- “(terminal, { mode:”
- “"observe"”
- “});”
- “relay =”
- “connect”
- “({ token:”
- “"rly_live_••••••••••••4f2a"”
- “(”
- “"wss://relay-02.corp.internal"”
- “);”
- “// The first key takes control and sends this screen's size.”
- “view.”
- “onKey”
- “async”
- “(key) => {”
- “takeControl”
- “({ cols:”
- “48”
- “, rows:”
- “30”
- “write”
- “(key); });”
- “SECURITY”
- “What happens when you sign in”
- “Signing in proves who you are. It does not let a new device type into your terminals. That takes a second, separate yes.”
- “Sign-in and device trust are two separate gates”
- “You”
- “Account”
- “Who is this?”
- “Trusted device”
- “May it type?”
- “INVESTIGATION”
- “Why the build takes 9 minutes”
- “Two thirds of the time goes to one step that runs twice. Nothing else is worth fixing first.”
- “Build steps by duration: type check 3.1 and 2.9 minutes, bundle 1.4, tests 1.1, install 0.5”
- “Type check”
- “Type check, again”
- “Bundle”
- “Tests”
- “Install”
- “3.1 m”
- “2.9 m”
- “1.4 m”
- “1.1 m”
- “0.5 m”
- “PLAN”
- “Moving the Host daemon to Rust”
- “Five steps, each one shippable. Old and new run side by side until the last, so any step can be undone.”
- “Migration timeline over six weeks”
- “Protocol”
- “Terminals”
- “Files”
- “Notifications”
- “Remove old”
- “BEHAVIOR”
- “Why a card is never charged twice”
- “A timeout does not mean the charge failed. Every retry carries the same key, so the bank can tell it is the same request.”
- “A timed out charge is retried with the same key and returns the first result”
- “Checkout”
- “Retry queue”
- “Bank”
- “same key”
- “timeout”
- “DECISION”
- “Which agent answers your question”
- “The agent that wrote the page is the best one to ask. When it is gone, a new one starts with its notes.”
- “Decision tree from question to original conversation, resumed conversation or new agent”
- “Your question”
- “Same conversation”
- “Still open”
- “Resumed”
- “Record kept”
- “New agent”
- “Gets the notes”
- “FLOW”
- “How a refund reaches the card”
- “We send it in seconds. The bank shows it in three to five days. Most questions to support fall in between.”
- “Refund timeline: requested, sent, accepted, visible on the card”
- “Asked”
- “Sent”
- “Accepted”
- “On the card”
- “0 s”
- “2 s”
- “40 s”
- “The bank waits here”
- “3 to 5 days”
- “COMPARISON”
- “Checkout before and after”
- “Seven screens became three. The two that went away asked for things we already knew.”
- “Seven checkout screens before, three after”
- “Before”
- “After”
- “41 s median, was 1 m 52 s”

### Script (default data and state-switched copy)

- “How a terminal reaches your phone”
- “What happens when you sign in”
- “Why the build takes 9 minutes”
- “Moving the Host daemon to Rust”
- “Why a card is never charged twice”
- “Which agent answers your question”
- “How a refund reaches the card”
- “Checkout before and after”
