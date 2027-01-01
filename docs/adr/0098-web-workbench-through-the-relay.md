---
status: accepted
---

# Restore the Web Workbench Through the Relay, Sharing the Rust Terminal Engine

Date: 2026-12-23. The owner set the goal and delegated the remaining choices under the brief "ultimate user experience, no legacy constraints, no technical debt, large changes are fine, follow best practice". Accepted by the owner on 2026-12-23. This replaces section 6 of [ADR-0087](./0087-native-desktop-workbench-on-nsh.md) and its rejection of a wasm-backed Web workbench. The rest of ADR-0087 stands.

ADR-0087 removed the browser workbench because a browser is slower than native and needs a second shell, input path, and test matrix. The owner now wants to sign in from any browser and work with agents on their own computers, as Mobile allows, and accepts those costs. We restore a **Web workbench** that connects only through the Relay, looks and behaves like the last Electron-era workbench, and shares the Rust terminal engine with Desktop.

> Amended on 2027-01-01 by [Design Decision 0272](../design/decisions/0272-the-browser-has-the-desktop-window.md), accepted by the owner and not implemented yet: the shell follows the current Desktop window instead of the Electron-era one, and the landing order below replaces the first-use page.

## Decision

### Product

- **Core parity (P1, P5).** Six capabilities must work on Web, Mobile, and Desktop: Inbox, viewing a terminal, taking control and typing, Chat, reviewing code changes, and recovering from a lost connection. A feature that changes one of them is done when all three clients have it. Other differences are allowed when registered in [client-capabilities.md](../client-capabilities.md).
- **One browser shell (P2, P3).** The Electron-era layout returns: left sidebar, tabs, splits, and right rail. Its colors, type, and components come from the current design tokens and boards. The sidebar also carries the existing Workspaces, Bots, and Settings, and `BrowserShell` is deleted. Sign-in opens the last location, or Inbox and the computer list on first use. (_Amended 2027-01-01, see below._)
- **One launch (P1, P4).** Splits, Files, Scratch, and Peek ship with the first public version. Stages below are engineering order on an integration branch, not reduced releases.
- **Narrow windows** show one pane at a time with viewing, replying, and typing, and no splits. The Mobile app remains the primary phone experience.
- **Browsers.** Current Chrome and Edge are supported and tested, including Chinese input on Chrome. Safari is not supported (owner decision, 2026-12-23). Firefox is best effort. Rendering uses WebGPU and falls back to WebGL2.
- **Shortcuts.** `@sigo/keymap` keeps owning the browser bindings and never claims a key the browser reserves. Closing the browser tab loses nothing: terminals live in the core, and reopening restores the location.
- **Links.** CLI open commands use Desktop when it is installed and Web otherwise; `--web` forces Web. A terminal link opened in a browser stays there.

#### The Desktop window and the way in (amended 2027-01-01)

- **The current Desktop window is the model (P1, P3).** The whole signed-in interface matches it, and the board `DeskShell` rules both clients. What a browser cannot have is left out: window controls, the menu bar, app updates, native menus and reserved keys.
- **There is no home page.** After sign-in the first that holds opens: the last location; a Space on the trusted computer that was online most recently; the Tasks of a Workspace, for people without a computer; the first-use page.
- **First use** keeps the shell and shows one next step: get Sigo for Mac when no computer is linked, or choose a computer when none has approved this browser. Trusted computers that are all offline are not first use.
- **An approval request is sent only when a person chooses a computer (P4 over P1).** Web connects in the background to every computer for which it holds a device key, and such an attempt never enrolls. A Cloud computer connects only when opened.
- **One pure TypeScript module groups, orders, folds and words `Agents` for Desktop and Web (P2, P3).** Components stay separate, NSH and React DOM.
- **Two releases, each whole.** The window comes first and needs no protocol change. Space icons follow ([ADR-0134](./0134-the-computer-owns-the-space-icon.md)). Each is built on one integration branch, with no old and new side by side.

### Connection and trust

- **Web also serves computers of the previous protocol (P4).** A merge releases Web within the hour, while people update their computers later. (_Since [ADR-0108](./0108-one-answer-to-compatibility.md), a merge that raises the protocol waits for a published Desktop that speaks it._) So against Environment protocol 1 everything works that Web offered before the workbench; only the workbench asks for version 2 and otherwise names the update. Host daemon, Desktop, Mobile and CLI stay on one version ([ADR-0095](./0095-control-survives-channel-reconnect.md)).
- **Relay only (P3).** The browser uses the account, Relay, and Secure channel even on the computer it runs on. The loopback workbench and Local owner cookie stay deleted.
- **New-device approval defaults to on for every device (P4 over P1).** Today an Environment with no stored choice trusts any device that signs in to the account, so a stolen account would give a shell on the computer. A browser-only rule would not help, because the device kind is self-reported. An Environment that explicitly stored `trust` keeps it, and Trusted devices are unaffected. Revoking or denying a device stores `approve` there too (SIGO-1265): a revocation names one device key, and whoever holds the account session could enroll another one. The owner can turn approval off again. A waiting browser shows its Verification code and names where to approve it.
- **Signing out ends device trust (P4).** Explicit sign-out revokes this browser on each reachable computer and deletes its device keys. For an unreachable computer, deleting the key makes the old trust unusable, and the stale row stays in the device list until removed. An expired account session keeps the key, so signing in again needs no new approval.
- **Storage.** Web keeps the metadata-only rule of [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md). Terminal bytes and conversation content are never persisted.

### Code ownership

The rule: **pure computation that Desktop also needs is Rust; network, storage, and page work is TypeScript.** Where Rust would be awkward, TypeScript wins.

| Part                                        | Implementation                      | Shared with |
| ------------------------------------------- | ----------------------------------- | ----------- |
| Terminal drawing                            | `sigo-terminal-renderer` as wasm    | Desktop     |
| Control, input sequencing, attention        | `sigo-terminal-machine` as wasm     | Desktop     |
| Typing, line editing and paste rules        | `sigo-terminal-input` as wasm       | Desktop     |
| Key encoding                                | `libghostty-vt` as wasm             | Same engine |
| Tabs, splits, focus, undo close             | `sigo-layout-machine` as wasm       | Desktop     |
| Terminal byte parsing                       | `libghostty-vt` as wasm             | Same engine |
| Connection, encryption, reconnect, app data | TypeScript contexts, Secure channel | Mobile      |
| Terminal resume cursor                      | TypeScript, next to channel client  | None        |
| Interface                                   | React in `apps/web`                 | None        |

- **One owner per state (P2).** `TerminalMachine` already assigns take IDs, epochs, and input sequence numbers, and so does the TypeScript `MountUplink`. Web uses only `TerminalMachine`; `MountUplink` becomes Mobile's. Image chunks share the input sequence space, so the machine must number them too. The TypeScript channel manager alone owns reconnect, so `sigo-environment-machine` is not used on Web.
- **One binding crate (P3).** A thin crate holds all `wasm-bindgen` code. The machine and renderer crates gain no browser types. The crate is `crates/sigo-web-bindings`; `packages/terminal-engine` loads it and Ghostty's parser on demand, and `pnpm build:wasm` builds both.
- **Terminal output does not cross between Rust and React.** Bytes go from the channel worker to the parser, and React receives only small state changes.
- **Desktop is unaffected.** The workbench loads lazily. The Desktop Web surface cannot route to it, and the packaged Desktop app contains none of its chunks or wasm.

## Stages and evidence

1. **One terminal through the Relay.** From a browser on another network, sign in, get approved, take control, type Chinese, lose and regain the network, and keep control within the grace period. Verify PTY bytes and size with the probe. Separate local typing time from the Relay round trip. The provisional local budget is below; the formal measurement moves to stage 4 and does not block stage 2.
2. **Shell.** Sidebar, tabs, splits, Inbox, and links; `BrowserShell` is deleted.
3. **Work surfaces.** Chat, changes, Files, Scratch, Peek, search, and image paste.
4. **Launch.** The core rows of the capability list pass on all three clients, the packaged Desktop app is re-verified, and stage 1 is repeated on staging. That run includes the formal measurement of first frame and key-to-pixel latency, on a real network and a real display, and confirms or replaces the provisional budget before launch.

The approval default and sign-out revocation ship before stage 4 and apply to all clients.

Guards change with the code. `post-cutover-guard` stops forbidding the Web workbench and keeps forbidding Electron and loopback paths. New checks fail when Desktop packages workbench code, or when a core capability lacks a test on any client.

### Engine size (2026-12-25, SIGO-1287)

Printed by `pnpm build:wasm` (gzip level 9). The prototype was 7.3 MB raw and 2.1 MB gzip in total, without `wasm-opt`.

| Module                                            | Compiled | gzip    | After `wasm-opt -O3` | gzip    |
| ------------------------------------------------- | -------- | ------- | -------------------- | ------- |
| Parser, `ghostty-vt.wasm`                         | 1038 kB  | 366 kB  | 940 kB               | 355 kB  |
| Renderer and machine, `sigo_web_bindings_bg.wasm` | 4060 kB  | 1533 kB | 3799 kB              | 1576 kB |

On 2026-12-24 (SIGO-1273), before input rules, links, search and images, the renderer and machine module was 3571 kB, 1475 kB with gzip.

`-Os` and `-Oz` save under 0.5% of the renderer's gzip size, so the build uses the speed level.

### Provisional typing latency (2026-12-23)

**Local budget: p95 at most 16 ms**, about one frame at 60 Hz. Local time is key to send plus echo to the next frame, without the Relay round trip.

The stage 1 prototype gave the numbers below. They are a reference, not a baseline: the machine was at load 22 to 28, while timing tests require 4 or less. Setup: Apple M2 Max, headless Chromium 159, WebGPU, a Relay on the same computer, 100 keys per run.

| Milliseconds, p50 / p95           | Draw at the next frame | Draw on arrival |
| --------------------------------- | ---------------------- | --------------- |
| Local total                       | 22.3 / 30.1            | 5.0 / 11.9      |
| Of which parse, build, and submit | 0.3 / 0.5              | 0.3 / 0.5       |
| Relay round trip                  | 7.2 / 14.7             | 6.9 / 13.2      |

Waiting for a frame dominates local time, so Web draws when output arrives. A local Relay does not show real network delay, and a headless browser does not show real display timing.

### Measured typing latency (2026-12-25, SIGO-1287)

**The local budget is not met.** Typing alone has a local p95 of 16.3 to 17.9 ms against 16 ms, in three valid runs. Setup: Apple M2 Max, headless Chromium 159, a Relay on the same computer, `web-typing-latency.spec.ts` with 200 keys per run. A run is valid at load 4 or less.

| Milliseconds, p50 / p95  | Valid         | Local total | Key to send | Round trip | Echo to frame |
| ------------------------ | ------------- | ----------- | ----------- | ---------- | ------------- |
| Alone, run 1             | Yes           | 3.9 / 17.9  | 1.8 / 17.4  | 2.3 / 3.3  | 0.9 / 3.1     |
| Alone, run 2             | Yes           | 4.1 / 16.8  | 1.8 / 16.8  | 2.2 / 3.0  | 1.0 / 3.2     |
| Alone, run 3             | Yes           | 4.0 / 16.3  | 1.7 / 15.8  | 2.2 / 3.1  | 0.9 / 3.6     |
| Three panes print, run 1 | Yes           | 40.2 / 50.0 | 25.4 / 33.6 | 1.2 / 2.0  | 16.4 / 18.6   |
| Three panes print, run 2 | No, load 4.07 | 41.7 / 50.2 | 26.1 / 33.9 | 1.2 / 2.0  | 16.4 / 18.6   |
| Three panes print, run 3 | No, load 4.03 | 41.2 / 50.3 | 26.2 / 33.9 | 1.2 / 1.9  | 16.3 / 18.7   |

The budget is applied to typing alone. Typing beside panes that print is reported, without a budget of its own.

- **Alone, the slow part is key to send.** It takes over 5 ms for about 31% of the keys, and it is the larger part of every key above 16 ms. The page asks the terminal Worker for the bytes of a key, because the Worker has the program's key modes. In a trace the Worker had the request within 1 ms, but its answer ran on the page only after the next frame. This fits Chromium holding other tasks back after a key.
- **Beside panes that print**, both parts on the page are slow, because one main thread draws every pane.

The next step for typing alone is to keep the key modes on the page and encode keys there, so a key leaves without waiting for the Worker. That is not tried. The echo also comes to the page as a task, so part of the wait may move to the echo, and only a measurement can show whether the budget is then met.

## Considered Options

- **Revert the deletion commits.** Rejected: it restores Electron and loopback paths and overwrites newer Workspaces and design work. `origin/feat/electron` is the source to port from.
- **All TypeScript, as before.** Faster to port, but layout and control rules would exist twice and drift.
- **All Rust, including the connection.** Rejected: Web would stop sharing the connection with Mobile, and `sigo-channel` and `sigo-protocol` do not compile for the browser today.
- **A Mobile-style single-terminal Web app.** Much smaller, but it does not give the workbench the owner asked for.
- **Predict typed characters locally to hide Relay delay.** Deferred: full-screen agent programs make wrong guesses visible. Revisit with stage 1 measurements.

## Consequences

- Two workbench interfaces are maintained indefinitely. Shared Rust changes must pass both Desktop and Web tests.
- The first connection of any new device takes one extra step. Someone with no Trusted device at hand must approve on the computer itself or through its CLI.
- Opening the first terminal downloads the wasm engine; Workspaces pages do not.
- Documents that describe shipped behavior (`README.md`, `CONTRIBUTING.md`, `docs/cli.md`, `docs/agents/storage-dictionary.md`, and the design manifest) change together with the code that makes them true.

## Out of scope

Cloud computers are not planned in the near term. They have no local person to approve a first device, so first-device trust and recovery must be designed before they are offered with approval on by default.
