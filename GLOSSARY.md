# Sigo

Sigo is an AI workbench: users run and supervise coding agents in terminals on their own environments and continue that work from the desktop app, mobile devices, and a browser ([ADR-0055](./docs/adr/0055-ai-workbench-positioning.md), [ADR-0087](./docs/adr/0087-native-desktop-workbench-on-nsh.md), [ADR-0098](./docs/adr/0098-web-workbench-through-the-relay.md)).

## Language

### Environments & access

**Environment**:
The Sigo server running on a computer, together with the state and trust boundary it owns. A computer has one **Installed environment** per OS user and account, and may also run **Development environments** ([ADR-0100](./docs/adr/0100-one-installed-environment-per-computer.md), implemented, not released yet (SIGO-1299)). An environment links to one account, but only the environment decides which devices to trust and when to revoke them ([ADR-0029](./docs/adr/0029-english-only-product-and-terminology.md)).
_Avoid_: Machine (in architecture/API), Host (when referring to the Sigo trust domain)

**Computer**:
The user-facing name for an installed or cloud environment in the UI (`Settings > Devices`, `This computer`, `Add computer`, `Computer offline`). Use `Environment` in architecture, API, and cloud concepts, and `Computer` in user-facing screens ([ADR-0029](./docs/adr/0029-english-only-product-and-terminology.md)).
_Avoid_: Machine (as the primary user-facing name for a host computer)

**Installed environment**:
The environment in the default state directory of a computer. An account lists it once per computer and OS user, even after a reinstall ([ADR-0100](./docs/adr/0100-one-installed-environment-per-computer.md), implemented, not released yet (SIGO-1299)). The UI calls it a `Computer`.
_Avoid_: Production environment, primary environment

**Development environment**:
An environment in any other state directory, such as one started by `pnpm dev`. It carries a label, and release builds show it only in Settings under `Development` ([ADR-0100](./docs/adr/0100-one-installed-environment-per-computer.md), implemented, not released yet (SIGO-1299)).
_Avoid_: Dev computer, test computer

**Host key**:
An account-specific fingerprint of a computer and OS user, used only to recognize that two environments share a computer. It is not a credential and grants no trust ([ADR-0100](./docs/adr/0100-one-installed-environment-per-computer.md), implemented, not released yet (SIGO-1299)).
_Avoid_: Machine ID, device ID, SSH host key

**Cloud environment**:
A 24/7 isolated environment hosted by Sigo for a user (`Running`, `Hibernated`, or `Waking`). In both the domain model and UI it behaves like any other environment, with automatic hibernation/wake. It runs within the owning account's daily **cloud computer time** ([Design Decision 0054](./docs/design/decisions/0054-cloud-environment-quota.md), [ADR-0046](./docs/adr/0046-feature-plans-own-models-and-one-billing-channel.md)). UI calls it the `Cloud computer`.
_Avoid_: Cloud VM, cloud sandbox, cloud bot, standby, dormant

**Account**:
A user's identity on a Sigo service. Devices signed into the same account can discover its linked environments, but account sign-in alone never grants direct access to an environment.

**Service**:
The backend providing accounts and relay transport—either the official Sigo service or a self-hosted instance. Every account and environment belongs to exactly one service. A service is identified by its **API origin** (`https://api.sigo.sh` for the official service), which advertises its **Relay origin** in `/.well-known/sigo` ([ADR-0040](./docs/adr/0040-separate-api-and-relay-origins.md)).

**Relay**:
The transport that forwards end-to-end encrypted traffic between devices and environments without seeing terminal contents. It has its own origin (`https://relay.sigo.sh` for the official service) and handles only WebSockets and the Live Preview proxy; Account and product APIs live on the API origin ([ADR-0040](./docs/adr/0040-separate-api-and-relay-origins.md)).

**Secure channel**:
The one connection between one app instance on a device and one environment. Every request and live update to that environment travels inside it, whether it is carried end-to-end encrypted by the relay, later a direct path, or on the same computer by the Host daemon's local socket under the Local owner credential. Only the channel itself closing ends it; a failed request leaves it open ([ADR-0066](./docs/adr/0066-one-secure-channel-per-device-and-environment.md), [ADR-0093](./docs/adr/0093-event-driven-desktop-and-idle-release-gate.md)).
_Avoid_: Tunnel, link, one-link, relay connection, Connection (which is a connector credential)

**Access session**:
The Host daemon's authorization for a Trusted device over one authenticated Secure channel. It ends when the channel closes, the device signs out, or its trust is revoked. A different channel authenticates the device again. See [ADR-0066](./docs/adr/0066-one-secure-channel-per-device-and-environment.md).

**Offline snapshot**:
A device's saved copy of an environment's metadata (computers, layouts, Inbox, agent states, terminal and Bot catalogs), shown at once while live state arrives and kept readable while the computer is offline. It never contains terminal screen bytes ([ADR-0054](./docs/adr/0054-offline-inbox-metadata-cache-and-terminal-byte-boundary.md), [ADR-0066](./docs/adr/0066-one-secure-channel-per-device-and-environment.md)).
_Avoid_: Cache (in product discussion), replica (reserved for the Host daemon's Workspace replica)

**Trusted device**:
A phone, computer, or browser that an environment has explicitly trusted to observe and take control of terminals. Revoking a device immediately terminates all of its active access on that environment.

**Machine target**:
Another core linked from the local core via `hc machine`, shown as a target under the host computer in layouts and terminal catalogs. It inherits the host environment's device authorization rather than approving Sigo devices separately or appearing in the account's computer list ([ADR-0024](./docs/adr/0024-machine-target-inherits-host-authorization.md)). User-facing UI refers to it as **Remote machine** to avoid colliding with `Computer` ([ADR-0029](./docs/adr/0029-english-only-product-and-terminology.md)).
_Avoid_: Remote computer, second environment, sub-core, bare "Machine"

**Default core**:
The `herdr-core` that `hc` and Herdr App use on a computer when nobody names another. Sigo uses it unless the person chose a different core, shares its Spaces and terminals with them, and sets it up when it is missing ([ADR-0137](./docs/adr/0137-sigo-sets-up-the-default-core.md)).
_Avoid_: Sigo's core, embedded core, main core

**AI workbench**:
Sigo's product category: one place to run, supervise, and answer coding agents in `herdr-core` terminals across a user's computers and devices ([ADR-0055](./docs/adr/0055-ai-workbench-positioning.md)). A **workbench** is its large-screen surface, with Spaces, tabs, and panes: the Desktop app window or the **Web workbench**. Mobile is a surface of the AI workbench without being a workbench.
_Avoid_: ADE, agent development environment, IDE

**Local workbench**:
The Desktop app's workbench opened directly against the local environment on the same computer. It works without an account or relay for local terminals, and can also open other computers after signing in.
_Avoid_: Local web, Companion page, localhost page

**Web workbench**:
The signed-in workbench in a browser. It uses the Desktop window layout and opens the last location, a trusted computer, Workspace Tasks or first use. It reaches every computer through the relay, including the computer the browser runs on. Desktop hosts individual **Web surfaces** and draws its workbench natively ([ADR-0098](./docs/adr/0098-web-workbench-through-the-relay.md), [Design Decision 0272](./docs/design/decisions/0272-the-browser-has-the-desktop-window.md)).
_Avoid_: Browser workbench, Web terminal, Web client

**Web surface**:
One Web page (a Workspace, Task, Document, Bot, or Explainer) hosted inside the Desktop app beside the workbench, sharing the Desktop app's account session and theme. Desktop Settings are fully native and never use a Web surface ([ADR-0087](./docs/adr/0087-native-desktop-workbench-on-nsh.md)).
_Avoid_: Workspaces webview, embedded web, web tab

**Web surface host**:
The one container per Desktop window that carries every Web surface. Loading, failure and recovery belong to the host, never to a single Web surface. The term never appears in UI copy.
_Avoid_: webview, Web surface (for the container)

**Host daemon**:
The one long-running Rust Sigo service on an environment (plus its on-demand Runtime process), supervised by the operating system under `sh.sigo.host.*`, that brokers local terminals, device trust, relay transport, and the local Workspace replica for every client on that computer ([ADR-0062](./docs/adr/0062-os-managed-host-daemon.md), [ADR-0072](./docs/adr/0072-rust-host-daemon-and-sigo-cli.md)). Quitting or updating Desktop leaves it running. UI copy describes the Computer's state (`This computer is online`). CLI operations commands such as `sigo daemon ...` and `sigo doctor` may use the word daemon.
_Avoid_: Companion, sigod, background service, agent (in this sense)

**Degraded**:
A computer that is online and serving its terminals while one of its features, such as Bots or Files, is unavailable. UI copy names the feature (`Bots unavailable`) with the action that restores it.
_Avoid_: Degraded (in UI copy), partially offline, broken

**Migration drift**:
A local store whose migration ledger differs from the migrations in this build: a migration has another name or other SQL, is missing, or is unknown. The features of that namespace are unavailable until the owner acts, and the Host daemon keeps serving terminals. Versions newer than the build knows are not drift; a rolled-back update leaves them.
_Avoid_: Corrupt store, schema mismatch

**Sigo CLI**:
The standalone Rust `sigo` command, an account-wide client for people and coding agents that reaches the account's Computers and Workspaces and installs and manages the local Host daemon ([ADR-0063](./docs/adr/0063-sigo-cli.md), [ADR-0072](./docs/adr/0072-rust-host-daemon-and-sigo-cli.md)). `hc` remains the single-core terminal primitive.
_Avoid_: Companion CLI, sigo client

**Local owner**:
The identity of a local workbench user on the host environment, proven by local access to the computer itself rather than by a trusted-device record. The local owner holds full authority over the environment (including device management and new-device approval), and appears to other clients as `This computer` (or `Another pane` within the same desktop host).
_Avoid_: Local device, admin, owner device

**Agent context**:
A Sigo CLI call whose process ancestry includes a coding agent (such as Claude Code or Codex) running in a `herdr-core` terminal ([ADR-0063](./docs/adr/0063-sigo-cli.md)). This includes commands a person invokes from within the coding agent. Authorized reads proceed, while a cross-Computer write, deletion, or device approval waits as a Request in the Inbox until a person approves it on any client.
_Avoid_: Agent mode, sandbox, untrusted caller

**New-device approval**:
An environment setting, on by default, that controls when an eligible new device becomes trusted. When off, eligible devices are trusted immediately. When on, the local owner or an existing Trusted device approves the new device after matching a Verification code.

**Verification code**:
A short code shown simultaneously on a pending new device and on the approving side so both sides can verify they are connecting the same environment and device.
_Avoid_: Verify code, OTP, pairing code

**Device code**:
The short login code displayed by `sigo computer link --device-code` on a headless server to link that environment to an account. Distinct from a `Verification code`.

**Add-device code**:
A one-time QR code displayed on the local Computer that starts Account sign-in and device enrollment for that Computer. New-device approval determines whether the phone needs a separate Verification code. User-facing UI entries use the label **Add phone**.

**Personal access token**:
A named, revocable secret created in Settings that signs scripts, CI, the `sigo` CLI, and agent automation into an account without an interactive sign-in. It is shown only once, may expire, and acts with the account's authority on product APIs but can never manage personal access tokens, sign-in methods, or the account itself. It is an account credential, not a device: environments still decide device trust on their own ([ADR-0050](./docs/adr/0050-personal-access-tokens-for-cli-and-automation.md)).
_Avoid_: Access token (collides with the Access context), API key, API token, PAT (in UI)

**Account session**:
One signed-in client's revocable hold on an account (a desktop app, a browser on Web, a phone). Each client has its own account session; signing one out or revoking it never signs out another. An account session is not device trust: environments still decide trust on their own.
_Avoid_: Login, device session (collides with trusted device access)

**Desktop sign-in**:
Signing the desktop app into an Account with approval in the system browser. The Desktop Account session and any Web Account session belong to their respective clients. When the browser already has an Account session, the user confirms with `Continue as <account>` instead of choosing a provider again.
_Avoid_: Browser login, OAuth redirect (in product copy)

**Desktop sign-in request**:
A short-lived Accounts Service record for one Desktop sign-in attempt. It connects browser approval to the initiating Desktop and records the outcome of that handoff.

### Spaces & terminals

**Terminal**:
An interactive program session owned and kept alive by core. Closing a pane showing a terminal does not stop it; it can be reopened from any trusted device.

**Space**:
The local workbench: a unit of tabs on a single core, private to its environment and never shared. A space records its initial directory and auto-names itself from its first terminal's current Git checkout or directory unless given an explicit name; clearing an explicit name restores auto-naming. Sidebar spaces are grouped by computer (regardless of how many cores run on that computer), with linked-worktree spaces nested under their repository's primary checkout space when present. A Space is herdr-core's own unit and is unrelated to a Workspace ([ADR-0056](./docs/adr/0056-workspace-space-document-terminology.md)).
_Avoid_: Project (a Workspace goal that groups Tasks), workspace (Herdr App's UI name for a Space)

**Space icon**:
The color and shape that tell one Space from another. The Environment of the Space assigns it when the Space is made and keeps what a person picks, so it is the same on every client ([ADR-0134](./docs/adr/0134-the-computer-owns-the-space-icon.md), not implemented yet).
_Avoid_: Space mark, Space avatar

**Tab**:
A set of panes split into rows or columns inside a space. Explicitly named tabs show that name; unnamed tabs (or tabs named after a bare program) follow their primary pane—the first pane running an agent, or else the first pane—showing its live agent title when informative, otherwise its program name or `Terminal`.

**Pane**:
A layout slot displaying content. Multiple panes may display the same terminal. A pane can be moved within its tab: beside another pane, along an outer edge of the tab, or swapped with another pane. Moving a pane rearranges the layout without restarting or reconnecting its terminal.

**Pane name**:
An optional name a person gives a pane, shared with Herdr App. It replaces the automatic title in that pane's header, need not be unique, and belongs to the pane rather than its terminal, so another pane showing the same terminal does not inherit it. Clearing it restores the automatic title.
_Avoid_: Terminal name (fixed when a terminal is created), pane title (the text currently shown, whether named or automatic)

**Pane overview**:
A temporary view over the Desktop window that shows every pane of the current Space as one card each, in tab order, so that a person can find a pane and go to it. Two panes that show the same terminal are two cards. UI copy: `Show All Panes`.
_Avoid_: Overview alone, tab list, Mission Control

**Terminal ID**:
The short identifier core assigns to a terminal, such as `t7`, or `vps/t3` on a remote machine. People and agents use it to point at one exact terminal wherever it is displayed.
_Avoid_: Terminal address (in UI copy), pane ID

**Close / Delete**:
**Close** (`Close`, `Close Space`) takes a pane, a tab or a Space off the Desktop window and ends the programs in it once its notice is gone. For the 5 seconds until then it can be undone, most recent first, from the window that closed it; undo covers panes, tabs, and the Space removed with its last tab. **Delete** (`Delete…`) ends the program of an agent and takes it out of the list. Neither touches the files the program changed.
_Avoid_: End, Kill (in UI copy), Close and keep running

**Unplaced terminal**:
A live terminal that no pane in its core's layout displays, whether its pane was closed or it was started without one. The Scratch terminal is not one. The Desktop sidebar lists the idle agents among them under **Without a tab**.
_Avoid_: Background terminal (also used for terminals in hidden tabs), parked terminal, detached terminal

**Workbench scene**:
The displayed workbench tab and its pane layout, content, and focus, with an optional Peek over the pane grid. A workbench with no Spaces shows an empty scene.

**Right rail**:
The single contextual side panel slot on the right edge of the desktop and web workbench shell, mirroring the left navigation sidebar on `surface-ground`. It hosts `Files` on a **Space**, and nothing on other views, with a persistent top-right toggle anchor and spring-driven open, collapse, resize, and overlay transitions ([ADR-0071](./docs/adr/0071-unified-contextual-right-rail.md), [Design Decision 0133](./docs/design/decisions/0133-unified-flat-right-rail-and-bot-home.md)).
_Avoid_: Right drawer, side card, secondary sidebar, inspector panel (in UI copy)

**Scratch terminal**:
The single kept-alive shell of a Files root, shared by every trusted device of its environment. It appears as **Scratch** in a desktop overlay and stays out of Inbox and terminal lists until **Open as pane** places it in the layout as an ordinary terminal.
_Avoid_: Quick terminal, Terminal panel, Popup terminal, Temp terminal

**Space repository**:
The Git repository containing a space's first terminal with a readable working directory (falling back to the space's initial folder), identified by target core and Git common directory. A space is not permanently bound to a repository; its repository follows the terminal's working directory.

**Worktree**:
A checked-out working directory of a Git repository on its own branch. The repository's own checkout is the main checkout (`Main checkout`); additional checkouts are linked worktrees.

**Worktree entrance**:
The controls that open a worktree in the current Space's repository or create one from a branch. Web and Desktop expose separate actions in the Tab bar Create menu and a combined picker in the computer header. Entering a checkout opens its existing Space or creates one with its first shell ([ADR-0023](./docs/adr/0023-worktree-entrance.md)).

**Observe**:
Reading a terminal's output without taking input ownership or resizing the running program's PTY. UI labels use `Observing` / `Observe`.
_Avoid_: Read-only, read-only mode

**Take control**:
The implicit transfer of input ownership so input goes from this device and the program resizes to its viewport. Triggered, as in Herdr App, by user attention on a terminal pane: typing, pasting, sending a reply, pressing on its terminal screen, or keyboard focus moving into it (clicking it, pane navigation, or opening or switching to it so it becomes the focused pane). Mounting, becoming visible, and foregrounding the window or page are passive: they never take control, not even of a terminal that nobody controls. Terminal Peek opens in Observing mode. Its first input key, paste, or screen click takes control and resizes the PTY to the Peek viewport. Scrolling, hovering, resizing, background connections, and uncommitted IME composition leave ownership unchanged. When another device takes control, the pane shows `<Device> just typed`. The displaced viewer stays Observing until it deliberately takes control again. Reconnecting is passive too: a device that held control when its Secure channel dropped gets it back on return, without resizing, only if no other device took control meanwhile ([ADR-0016](./docs/adr/0016-size-follows-attention.md), [Design Decision 0083](./docs/design/decisions/0083-terminal-peek.md)).

**Control grace**:
The short window after a holder's Secure channel drops in which its control waits for that same running client to return, keeping the program's size and input path untouched. The holder gets control back on return only if the terminal is still the same program and no other device took control meanwhile; another device taking control ends the window at once, and so does the holder closing the terminal pane itself. A daemon restart is the same situation: control that was held before the restart waits the same way for its holder ([ADR-0095](./docs/adr/0095-control-survives-channel-reconnect.md)).
_Avoid_: Detach grace (that keeps output, not control), lease grace

**Message box**:
A card above the key bar of the mobile terminal, opened and closed by the person, for writing a prompt before it is sent: text is edited locally as a draft, then sent to the terminal whole, followed by Enter. Writing a draft does not take control; sending does ([Design Decision 0200](./docs/design/decisions/0200-terminal-input-like-herdr.md)).
_Avoid_: Reply bar, compose box, input field (for this surface)

**Direct typing**:
The default way of typing into a terminal: every key goes to the terminal as it is pressed, with IME composition drawn at the terminal cursor ([Design Decision 0200](./docs/design/decisions/0200-terminal-input-like-herdr.md)).
_Avoid_: Raw mode, live input, keystroke mode

**Key bar**:
The row of terminal keys (esc, ctrl, alt, tab, arrows, control combinations, moving around) at the bottom of the mobile terminal, with Enter and the buttons for the keyboard and the message box. Its keys always go to the terminal immediately, also over a draft.
_Avoid_: Accessory bar, toolbar (for this row)

**Redraw**:
Triggering a full-screen repaint of the terminal program (`Redraw terminal`) when the current device holds control, fixing display corruption without clearing history or reconnecting. Unavailable while only observing.

### Chat

**Conversation**:
A context thread an agent keeps under its own ID. One **Terminal** can run several conversations one after another, for example after `/clear` or a resume ([ADR-0086](./docs/adr/0086-chat-view-over-the-agents-own-program.md)). Distinct from a **Bot conversation**.
_Avoid_: Session, agent session, thread

**Transcript**:
The record of a **Conversation** that the agent itself writes on its environment. Sigo only reads it.
_Avoid_: Chat log, history file

**Chat view**:
A view of an agent **Terminal** that shows its current **Conversation** as messages, with a composer whose input goes to that same agent. Its counterpart is the terminal view; switching between them never changes the terminal. The agent is always its own interactive program, however it was started, so one terminal can switch views at any time on any device.
_Avoid_: Chat mode, chat session, native chat, chat bridge

**Chat state**:
What every **Chat view** of a terminal draws: a list of rows and one status, computed by the Host daemon from the **Transcript**, the screen and the agent's hooks. It is the same on every device, and devices only draw it ([ADR-0102](./docs/adr/0102-one-chat-state-computed-by-the-host.md)).
_Avoid_: Chat snapshot, chat model, display entries

**Panel**:
The agent's own screen, live, in the **Chat view**, with the keys it takes. It shows whatever Sigo cannot offer as a question with options, so nobody has to go to the terminal ([Design Decision 0198](./docs/design/decisions/0198-everything-an-agent-asks-is-answered-in-chat.md)).
_Avoid_: Needs the terminal, terminal preview, dialog

**Stop**:
Ending the agent's current turn without ending its **Terminal**, by the agent's own stop key (Esc for Claude Code and Codex). Sigo asks core to press it, from Chat or anywhere else. A turn stopped from Chat or from the terminal ends with a `Stopped` notice in the **Chat view**. The agent keeps its **Conversation** and takes the next message.
_Avoid_: Interrupt, interrupted (a terminal lost to a restart, see **Interrupted**), cancel, abort, kill

**Agent setting**:
A choice an agent offers for its **Conversation**, such as its model, thinking level or mode, named and listed by the agent itself. A choice made in the **Chat view** sticks to that conversation ([decision 0109](./docs/design/decisions/0109-chat-agent-settings-and-commands.md)).
_Avoid_: Config option (in UI copy), preference, mode (unless the agent names it so)

**Agent skill**:
A skill that a coding agent owns and loads by itself. Sigo only reads the agent's own list and shows it in the `/` and `$` menus of the **Chat view** ([ADR-0099](./docs/adr/0099-agent-command-lists-from-short-lived-processes.md), [decision 0204](./docs/design/decisions/0204-chat-commands-and-skills-from-the-agent.md)); it never creates, edits, installs or turns one off. Each entry of that list has a source: `project` (the terminal's folder), `personal` (the user's home), `plugin` (a plugin of the agent), `system` (shipped with the agent), or `builtin` for an **Agent command** the agent has built in. Distinct from a **Skill**, which belongs to a Sigo bot and carries version provenance and taint. UI copy says `Skill`.
_Avoid_: Skill (in code and docs, where a bot's **Skill** could be meant), plugin (a plugin is where an agent skill can come from, not another word for it)

**Agent command**:
A slash command of a coding agent, built in or written by the user, that the agent lists next to its **Agent skills** and runs when it is sent as a message. All of them work in the **Chat view** ([ADR-0102](./docs/adr/0102-one-chat-state-computed-by-the-host.md)). Distinct from a **Command**, which is Sigo's own. UI copy says `Command`.
_Avoid_: Command (in code and docs, where Sigo's own **Command** could be meant), slash command (in UI copy)

### Files

**Files root**:
The folder the Files rail shows: the Git top level of a terminal's working directory, or that directory itself outside a repository. It follows the focused pane unless pinned, and each root keeps its own expansion, scroll position, and selection ([ADR-0038](./docs/adr/0038-files-context-and-files-channel.md)).
_Avoid_: Workspace folder, project root

**Peek**:
The single transient overlay that shows one file, one terminal, or one **Explainer** over the workbench pane grid, or what an agent did on a Task over the page of its Bot ([Design Decision 0267](./docs/design/decisions/0267-what-an-agent-did-can-be-seen-after-its-terminal.md)). Opening it leaves every terminal's PTY size unchanged ([Design Decision 0081](./docs/design/decisions/0081-files-rail-peek-and-file-pane.md), [Design Decision 0083](./docs/design/decisions/0083-terminal-peek.md)).
_Avoid_: Preview tab, quick look, popup

**Changes sheet**:
The window over the workbench that shows every working-tree change of the Files root, one file under the other, with the list of files beside them. It only shows; nothing is staged or discarded in it ([Design Decision 0187](./docs/design/decisions/0187-changes-open-as-one-sheet.md)).
_Avoid_: Diff popup, review window

**File pane**:
A pane in the layout that shows one file read-only, created by pinning a peek. It has no tabs and no history.
_Avoid_: Editor, file tab

**Working-tree change**:
A file that differs from `HEAD` in a worktree: added, modified, or deleted. The Files rail, the Changes view and the Changes sheet show the same working-tree changes.
_Avoid_: Dirty file, diff (for the file itself)

**Agent write**:
A recent change to a file inside a Files root while an agent there is `Working`. Shown as a dot on the row and a tint on the lines just written.
_Avoid_: Live edit, agent edit lock

### Inbox & attention

**Agent state**:
The work status explicitly reported by an agent running inside a terminal: **`Needs you`**, **`Working`**, **`Done`**, **`Idle`**, and **`Error`**. Sigo only relays what the program reports and never infers agent state from screen text; terminals that never report a status are ordinary terminals.
_Avoid_: Waiting for you, Waiting on you, In progress (that is a Task or Project status), Completed (as canonical agent state labels)

**Agent limit**:
One rolling allowance window of an agent's vendor subscription on an environment, such as the 5-hour session window or the weekly window: how much is used, when it resets, and when the agent last reported it. Sigo shows only what the agent itself reports on that environment, per environment and agent, and never merges environments that may share a vendor account. A **Bot** that relies on an agent whose limit is used up waits until that limit resets ([ADR-0053](./docs/adr/0053-agent-limits-from-agent-reported-local-channels.md)).
_Avoid_: Usage, quota, rate limit, credits, AI usage

**Inbox**:
The data behind the cross-computer list of agents and requests. Web and Desktop show it under `Agents`, with pinned agents first and groups by State or Space. The State groups are `Needs you`, `Done`, `Working` and `Idle`. Helpers appear beneath their agent. Operations to approve and waiting Local Tasks appear in `Needs you`. Workspace mentions and requests mark `Tasks`, and pending device requests mark `Settings` ([Design Decision 0272](./docs/design/decisions/0272-the-browser-has-the-desktop-window.md)). Mobile still calls this view `Inbox`. It includes Workspace Tasks by person and a collapsed `Snoozed` group ([Design Decision 0067](./docs/design/decisions/0067-delivery-and-review.md), [ADR-0033](./docs/adr/0033-personal-accounts-and-boards.md)).
_Avoid_: Pending items (as the name of the Inbox view or notification channel)

**Done**:
An agent that finished its current turn and has not yet been viewed by the user. Viewing that turn on any client moves the agent to `Idle`.
_Avoid_: Completed

**Request**:
A point where an agent pauses and waits for human input—such as a permission prompt, a question, or a sign-in. Request cards use the sub-label `Waiting for reply`.

**Stale request**:
A request that has already been answered, superseded by a newer request in the same terminal, or ended with its terminal, and therefore can no longer be answered from a notification or quick reply.
_Avoid_: Expired request, stale alert, stale issue

**Quick reply**:
Inspecting the last few lines of a terminal and sending a key or reply to its active request without opening the full terminal view. It verifies the request is still active before sending and implicitly takes control on send.

**Inbox mark**:
Per-environment user triage state shared across trusted devices (Task rows keep the same marks per person across their Workspaces): read, snoozed (`Remind in 1 hour`), muted, and pinned. Marking as unread reverses read so a recently viewed agent returns to `Done`.

**Pin**:
A person's choice to keep a Bot, Space, agent or Project in `Pinned`, the first group of the sidebar. It moves the row there and changes nothing about the thing itself: its state, mute and snooze stay. Whoever owns the thing keeps its pin, and the pin goes away with it; only the order of the pins belongs to a device ([ADR-0135](./docs/adr/0135-a-pin-is-kept-by-the-owner-of-what-is-pinned.md), not implemented yet: today agents are pinned inside `Agents`, and Projects in a group of their own).
_Avoid_: Favorite, star, bookmark, Pin to sidebar

**Snoozed**:
The group at the end of `Inbox`, collapsed by default, holding rows temporarily deferred by a snooze mark (such as `Remind in 1 hour`). A snoozed row leaves its active priority group until its snooze expires, is cleared, or a new urgent event wakes it.
_Avoid_: Deferred, Hidden, Later (as the Inbox group name)

**Interrupted**:
A terminal that stopped because its computer restarted or its host process was lost rather than exiting normally or being ended. An interrupted agent can be resumed in its original directory and pane slot.

**Handoff**:
Surfacing the terminal the user was just viewing on their computer at the top of mobile `Inbox` (`Just left <Computer>` / `Pick up <Title>`) so they can continue with one tap.
_Avoid_: Continue watching

### Commands & navigation

**Command**:
A named product operation the user can invoke on its own, registered once and reached the same way from the Command palette, keyboard shortcuts, menus, and buttons. A Command may take a subject, such as the Space it renames ([ADR-0065](./docs/adr/0065-command-registry-and-command-palette.md)). Distinct from an **Agent command**, which a coding agent owns.
_Avoid_: Action (as a separate concept from Command), shortcut (for the action itself)

**Computer filter**:
The one Computer whose Spaces, agents and Bots the sidebar lists, and where Search starts, or all of them. On Desktop it starts at the Computer that Desktop runs on. On Web it starts at all Computers, because a browser sits at none of them ([Design Decision 0272](./docs/design/decisions/0272-the-browser-has-the-desktop-window.md)). It follows the Space in front and hides nothing that waits for an answer: its button says so. A Machine target belongs to its host Computer. User-facing copy names the button `Filter by computer`.
_Avoid_: Computer switcher, active computer, scope (which is a Scope of the Command palette)

**Command palette**:
The single keyboard-first entry point that finds any Palette item and runs Commands on it, the same model on desktop, web, and mobile. User-facing copy names it `Search`.
_Avoid_: Launcher, Go to, quick open, spotlight

**Palette item**:
One selectable result in the Command palette: a Space, terminal, Bot, Bot conversation, Task, Project, Workspace, Document, Explainer, computer, settings page, or Command. Each has one primary Command and may have more.
_Avoid_: Result, entry, row (in domain language)

**Scope**:
A restriction of the Command palette to a kind of Palette item or a container, such as Spaces, Commands, or the terminals in one Space, shown as a removable chip in the search field.
_Avoid_: Filter, mode, prefix (for the restriction itself)

**Favorite**:
A Palette item the user keeps in the Favorites group of the empty Command palette on this device. To be removed: a **Pin** takes its place ([ADR-0135](./docs/adr/0135-a-pin-is-kept-by-the-owner-of-what-is-pinned.md)).
_Avoid_: Any new use

**Palette memory**:
What the Command palette learns on one device to rank Palette items: what was opened recently and often, and which item was chosen for a given query. Never synced off the device.
_Avoid_: History, frecency (in user-facing copy)

### Workspaces and Tasks

**Account**:
A person's individual identity on a service. Signing up creates only the account: no Workspace, team, or organization. The account owns its environments, Spaces, terminals, bots, bot conversations, connections, and usage, and has no plan ([ADR-0033](./docs/adr/0033-personal-accounts-and-boards.md)).
_Avoid_: organization, org, team (none exist in Sigo)

**Workspace**:
The only shared container in Sigo, with Tasks, Documents, Designs, **Explainers** shared by their owners, one Owner, and optional invited Members and Guests. A Workspace has a name, its own labels and statuses, and a 2-5 letter **Workspace key** (for example `PAY`) that prefixes its Task numbers. A Workspace key is unique among one Owner's Workspaces, and a Task's former numbers under an earlier key keep resolving to the same Task. Solo use is a private Workspace whose only member is its Owner. A Workspace is not an organization: it owns no Bots or connections. It has its own **Plan**. It groups Tasks into **Projects** and has no cycles, estimates, or integrations, and is unrelated to Herdr App's workspace ([ADR-0056](./docs/adr/0056-workspace-space-document-terminology.md), [ADR-0033](./docs/adr/0033-personal-accounts-and-boards.md), [ADR-0034](./docs/adr/0034-board-docs-and-designs.md), [ADR-0036](./docs/adr/0036-personal-workspace-entitlement-and-service-split.md), [Design Decision 0072](./docs/design/decisions/0072-task-properties-relations-subtasks.md)).
_Avoid_: Space (herdr-core's unit of tabs), organization, team, board, design board (which means a `.dc.html` file and never appears in product copy)

**Deleted Workspace**:
A Workspace its Owner deleted: hidden from every member at once and listed under `Recently deleted` for its Owner, who can restore it for 7 days before it and its content are permanently deleted.
_Avoid_: Archived Workspace, trashed Workspace

**Workspace recovery point**:
A verified state of one Workspace's shared content at a specific time. Recovering it keeps the Workspace's current access rules and respects permanent deletions.
_Avoid_: Earlier version (one body), Recently deleted (an Owner's undo window)

**Plan**:
The tier of a Workspace: `Free` or `Business`. It sets that Workspace's active Tasks, version history, and storage, and Business adds **Lark verification**. Business is billed for the Owner and each Member; Guests, Bots, coding agents, and Members whose access is paused are not billed. An Account has no plan, and personal features such as Bots and Routines are free within operational limits that are equal for everyone. Going over a limit never deletes anything or removes anyone. The Owner pays through Stripe on the web ([ADR-0127](./docs/adr/0127-workspaces-are-billed-and-personal-features-are-free.md), not implemented yet).
_Avoid_: Account plan, Pro, Max, subscription tier (in UI), credits

**Free model**:
Sigo's hosted model, with a small daily allowance that is the same for everyone and is never sold or enlarged. When it runs out, Bots pause until the daily reset or until the person connects their own model (an API key or a coding plan) in `Models`. Routines always need the person's own model ([ADR-0046](./docs/adr/0046-feature-plans-own-models-and-one-billing-channel.md)).
_Avoid_: Credits, AI usage, model allowance (as something a plan grants)

**Cloud computer time**:
The daily cloud environment runtime of an Account, resetting each day and never sold. The Cloud computer is not offered for now, and no plan includes it ([ADR-0127](./docs/adr/0127-workspaces-are-billed-and-personal-features-are-free.md), not implemented yet).
_Avoid_: Cloud hours (monthly), quota top-up

**Workspace member**:
An Account with active membership in a Workspace and one **Workspace role**: `Owner`, `Member`, or `Guest`. Every Workspace has exactly one Owner, who alone removes people, changes roles, transfers ownership, and deletes the Workspace. Members create, edit, delegate, comment on, and review; they also invite people when the Workspace allows `Members can invite` (on by default). Active membership is required for shared reads and writes. When a member leaves or is removed, their name stays on past comments and decisions with the label `Former member`, their bots leave the Workspace, review requests naming them are canceled, and invitations they sent are revoked.
_Avoid_: Seat, collaborator (as a role), Admin (no such role)

**Guest**:
A Workspace member with the `Guest` role who sees the whole Workspace, comments, and decides on review requests naming them, but never creates or edits Tasks, Documents, or Designs, delegates to bots, or adds bots. Guests are available on every plan and are never billed.
_Avoid_: Viewer, external member, per-item share (Tasks, Documents, and Designs have no per-item sharing)

**Invitation**:
An expiring (7 days), revocable, single-use offer, addressed to an email, to join a Workspace with a given role. The person signed in with that verified email sees it in `Inbox` and on a preview of the Workspace, and becomes a member only by choosing `Join`. The invite flow always discloses that members can see existing Tasks, Documents, Designs, and published evidence on the Workspace.
_Avoid_: Invite (as a noun for the link)

**Invite link**:
A reusable link to join a Workspace with one role chosen by the Owner, off by default, optionally expiring, and invalidated at once when the Owner resets it.
_Avoid_: Invitation (which is single-use and addressed to one email), share link

**Access request**:
A non-member's request to join a Workspace, made from a link to something on it. It goes to every person who may invite, and approving it makes the requester a member.
_Avoid_: Join request, permission request

**Lark verification**:
A Workspace's rule that its Members prove, through a Lark app its Owner set up, that they work at one Lark company. It holds per person and Workspace, on all of that person's devices. It is proven once: Sigo does not notice that someone has left the company. The Owner is never locked out, and Guests are exempt. A Member who does not verify in time has their access paused, not their membership removed, and their Account, Bots, and Computers are untouched ([ADR-0128](./docs/adr/0128-lark-verification-guards-a-workspace.md), not implemented yet).
_Avoid_: SSO (in UI), organization login, Lark as a **Chat app** (which a person connects to their own Bot)

**Workspace address**:
The name of a Workspace in links, such as `edgex` in `sigo.sh/edgex/tasks/EDG-1`. Every Workspace has one. It is unique across that service and changeable by its Owner, and a former address keeps leading to the same Workspace. The UI calls it `Workspace URL`. Distinct from the **Workspace key**, which prefixes Task numbers and is unique only among one Owner's Workspaces ([ADR-0136](./docs/adr/0136-the-path-names-the-page.md)).
_Avoid_: Workspace address (in UI), Workspace key, slug, domain

**Sign-in link**:
The link that signs colleagues in to one Workspace with Lark, such as `sigo.sh/lark/acme`. It ends in the **Workspace address** and gives no access by itself, unlike an Invite link: Lark verification and automatic joining decide who enters.
_Avoid_: Workspace URL, login URL, Invite link

**Ownership transfer**:
The Owner's offer to make one existing Member the Owner. The Workspace keeps its plan, and the recipient of a paid Workspace confirms a payment method before accepting; the previous Owner then stays as a Member.
_Avoid_: Promote to Owner, hand-off

**Task**:
A unit of work with a title and a description (which may hold an **Acceptance checklist**) that stays open until a person accepts one **Delivery revision** of it or cancels it. A Task is kept in exactly one place, on one computer (a **Local Task**) or on one Workspace (a **Workspace Task**), and that place alone decides whether it is accepted. Who created it, a person or a Bot acting for a person, never changes what it is: a Bot works a Task a person wrote exactly as it works one it created. A Task has at most one **Assignee**, a person or a Bot. No Bot holds a copy of a Task, and the work done on a Task belongs to the Task ([ADR-0114](./docs/adr/0114-attempts-are-their-own-context.md)). `Needs you` is never a Task status; it is derived per person in `Inbox` ([Design Decision 0065](./docs/design/decisions/0065-task-first-class.md), [ADR-0033](./docs/adr/0033-personal-accounts-and-boards.md)).
_Avoid_: Bot task, ticket, item, issue (when referring to a Task; a GitHub Issue stays a GitHub Issue)

**Local Task**:
A Task kept on one computer and seen only by that computer's owner, with nothing beyond its title, description, its **Assignee** (the computer's owner or one of their Bots there), and whether it is open, accepted, or canceled. It needs no account and no Workspace, and it can be read and accepted only while its computer can be reached. Its owner may move it to a Workspace, where it becomes a **Workspace Task** and stays the same Task; a Workspace Task never moves back to a computer.
_Avoid_: Bot task, private Task, draft Task, offline Task

**Workspace Task**:
A Task kept on one Workspace and seen by its members, numbered within it (for example `PAY-41`), which adds to the Task priority, labels, optional due date, relations (`Blocked by`, `Blocking`, `Related to`, `Duplicate of`), an optional parent Task, ordered **Sub-tasks**, links to external items, threaded comments, and a **Task status** from its Workspace's list. An agent can take it with `sigo task start`, in a terminal or outside of one. The start assigns an unassigned Task to the person whose agent it is and records the agent, computer and start time. The agent delivers a **Delivery revision** or gives up with `sigo attempt report`.
_Avoid_: Shared Task, cloud Task, team Task

**Task comment**:
What one Workspace member or Guest wrote on a Workspace Task, always inside one **Comment thread**. Only its author edits it; its author or the Workspace's Owner deletes it. One written by a coding agent for a person is that person's comment and names the agent (`Leen via Codex`).
_Avoid_: Note, message, reply (for the first comment of a thread), Bot comment (for one a person's coding agent wrote)

**Comment thread**:
One comment and its replies, one level deep, on a Task or anchored in a Document. It is open or resolved, may name one of its comments as the **conclusion**, and opens again when someone replies.
_Avoid_: Conversation (which is a coding agent's), discussion, nested reply

**Reaction**:
One emoji that a person adds to a Task or Document comment. A person adds each emoji once to a comment and can take it back. It goes and comes back with its comment.
_Avoid_: Like, vote

**Follower**:
A Workspace member or Guest who hears about a subject (a Task or Document). Its creator, anyone who comments or is mentioned, and a Task's Assignee follow it until they stop. Only they can then follow it again. Every member sees who follows the subject.
_Avoid_: Subscriber, watcher

**Update**:
Something new on a subject (a Task or Document), unread until the person reads it on any device. A mention waits for the person, and reaches them even after they stop following the subject. An assignment by somebody else waits until the person sees the Task, it is no longer theirs, or it is gone. A result that waits for the person's review waits until somebody decides, whatever they read. On one Task a mention comes before a review and a review before an assignment ([ADR-0125](./docs/adr/0125-what-waits-for-a-person-reaches-the-phone.md)).
_Avoid_: Notification (as the name of the unread item), Inbox item

**Task status**:
Where a Task stands, named by its Workspace, for example `Todo` or `In review`. Every status belongs to one fixed **status category**, and its name, description, color, and place in that category are the Workspace's own. The default set is `Backlog`, `Todo`, `In progress`, `In review`, `Changes requested`, `Done`, `Canceled`, and `Duplicate`. The Owner and Members edit the list ([ADR-0088](./docs/adr/0088-task-statuses-with-roles-and-merge-on-delete.md), [Design Decision 0154](./docs/design/decisions/0154-workspace-statuses.md)).
_Avoid_: State, stage, column, workflow state

**Status category**:
One of five fixed kinds of Task status, in this order: Backlog, Unstarted, Started (open), Completed, Canceled (closed). The category decides a status's icon shape, its place in lists, and whether a Task counts as done. A status never changes category.
_Avoid_: Status type, status group

**Status role**:
A move Sigo makes by itself, such as where new Tasks start or where a review request puts a Task, together with the one status that receives it. Each role names one status in the categories it allows, and one status may hold several roles. Roles say where Sigo puts a Task, never whether a review or delegation is happening.
_Avoid_: Anchored status, locked status, system status

**Deleted status**:
A status that now stands for another one. Tasks in it show the other status, and deleting can be undone.
_Avoid_: Archived status, merged status

**Sub-task**:
A Task that is part of another Task, its parent. It is a full Task with its own number, status, and **Assignee**; it follows its parent's Project, has a shared place among its siblings, and may have sub-tasks of its own. The tree says what a Task consists of, never what must finish first; that is `Blocked by`. A parent's status and its sub-tasks' statuses never change each other ([ADR-0074](./docs/adr/0074-sub-task-tree-in-workspace-store.md)).
_Avoid_: Child issue, step, stage, checklist item

**Manual order**:
The one order of all Tasks on a Workspace that people set by moving Tasks, shared by every member and every view. A list or Kanban shows it when its ordering is `Manual`; any other ordering sorts by a property and leaves Manual order untouched. It is separate from **Sub-task order**: moving a Task in Manual order never changes its place among its siblings, and the reverse.
_Avoid_: Rank, position, sort order, custom order

**Sub-task order**:
The place of a Sub-task among the other sub-tasks of the same parent, shared by everyone and shown wherever a parent lists its sub-tasks.
_Avoid_: Sibling order, sort key

**Task view**:
A named way to look at the Tasks of a Workspace: which ones show, and how they are laid out, grouped, and sorted. Every Workspace has the built-in `All tasks`, `My tasks`, `Active`, and `Backlog`; people add their own. A Task view is private to its creator or shared with the Workspace, and it never changes a Task. What someone changes on one without saving is theirs alone, on that device ([Design Decision 0216](./docs/design/decisions/0216-task-views.md)). UI copy says `View`.
_Avoid_: Saved filter, board, perspective, smart list

**Find in view**:
Narrowing the Tasks that the open **Task view** or Project Task list already shows to those that match some text, without leaving it. It respects the filters, is never part of the Task view, and normally ends when another Task view is opened. Distinct from the **Command palette**, which UI copy names `Search` and which looks across every Workspace ([Design Decision 0281](./docs/design/decisions/0281-find-in-view.md)).
_Avoid_: Search (for this), filter (for the text), quick filter

**Kanban column**:
One value of the Kanban grouping property, such as one status, priority, owner, label, or Project, plus a `No <property>` column where the property can be empty. Moving a Task to another column sets that property; the label column swaps one label for another.
_Avoid_: Lane, bucket, board column

**Swimlane**:
A horizontal band of a Kanban for one value of a second grouping property. Moving a Task to another swimlane sets that property too.
_Avoid_: Row group, sub-group

**Sub-task progress**:
The completed direct sub-tasks of a Task out of those that are not canceled, for example `2/4`.
_Avoid_: Completion percentage, roll-up

**Acceptance checklist**:
The `- [ ]` items in a Task's description that say how to tell the Task is done. An item has no owner, status, or number; work that needs those is a Sub-task.
_Avoid_: Sub-tasks (for checklist items), acceptance criteria field

**Assignee**:
Who has a Task: a Workspace member with the `Owner` or `Member` role, or a Bot of such a member, and at most one of them. Guests are never Assignees. The Assignee is also the **Supervisor** of the work on the Task. A Bot has one owner, so an assigned Task always has one person behind it, the member or the Bot's owner, who reviews its results. A Task without an Assignee is unassigned, and no work runs on it. When a member leaves the Workspace or becomes a Guest, their live Tasks and those of their Bots are unassigned. A **Local Task** is always assigned, to the owner of its computer or to one of their Bots there. In UI: `Assign to <name>`, `Assign to me`, `Unassign`, `Unassigned` ([ADR-0114](./docs/adr/0114-attempts-are-their-own-context.md), Workspace Tasks support assignment to members. Local Tasks support assignment and supervision by a person or a Bot).
_Avoid_: Task owner, owner (of a Task: a Workspace, a computer and a Bot have owners), delegate (as a field), responsible

**Label**:
A named, colored word from a Workspace's own list that its Owner and Members put on Tasks, for example `Bug` or `Safari`. A Task may have several. A label belongs to the Workspace, not to the Task, so renaming it changes it on every Task. Its optional description says when to use it, for people and agents alike. Labels are only for Tasks ([ADR-0076](./docs/adr/0076-task-labels.md)).
_Avoid_: Tag, category

**Label group**:
A named set of labels, for example `Type`, that allows either one or several of its labels per Task. A group is never put on a Task itself, and groups do not nest.
_Avoid_: Parent label, scoped label, label category

**Archived label**:
A label no longer offered for new use. Tasks that have it keep it, and it can be restored at any time.
_Avoid_: Retired label, disabled label

**Merged label**:
A label that now stands for another one. Every Task that had it shows the other label instead.
_Avoid_: Alias, duplicate label

**Acting agent**:
The coding agent through which a person changed a Task, shown as `via Codex`. The person still answers for the change. The agent reports its own name, so it informs readers and proves nothing ([ADR-0077](./docs/adr/0077-task-writes-record-the-acting-agent.md)).
_Avoid_: Author, actor (for the agent)

**Deleted Task**:
A Task removed from every list and kept in its Workspace's trash for 30 days, during which the person who deleted it or the Workspace Owner can restore it with the same number. Deleting a Task deletes its sub-tasks with it, and restoring it brings the same ones back. Its number is never reused.
_Avoid_: Archived Task, trashed Task

**Project**:
A shared goal on one Workspace that people and their Bots move toward. It says what has to be true when it is done, keeps how far it is, what was decided and what proves it, and stays open until a person confirms that the goal is met ([ADR-0131](./docs/adr/0131-a-bot-moves-a-project-forward.md), the Bot workflow is planned). A person can write it by hand, with a name, icon, one-line summary, a **Project lead** (a Workspace member, never a Bot), an optional target date, and a **Project status**: `Planned`, `In progress`, `Paused`, `Completed`, or `Canceled`. A Task belongs to at most one Project. A Project has an end and is closed when its goal is met; a long-lived product area is a Workspace or a label, not a Project, and work that never ends, such as the bugs of one service, belongs to a **Routine** and its Tasks. Every Workspace member sees every Project; a Project has no member list, and its people are its lead and its Task owners. **Project progress** counts the outcomes that are met out of all active outcomes. The previous brief is a Document of the Project ([ADR-0131](./docs/adr/0131-a-bot-moves-a-project-forward.md)). Only the lead and the Owners of the Workspace can change its lead or status, delete it, or restore it.
_Avoid_: Epic, initiative, milestone, folder, chat, area, Space (herdr-core's unit of tabs)

**Outcome**:
A sentence on a Project that is true or not, such as `The shop can send a receipt`, under which its Tasks and its evidence stand. Evidence is an accepted delivery of a Task, a Document, a link or a check, so an outcome can be met without a Task. All outcomes together say when the Project is done. It is `Met` when its evidence shows that it is true, not when its last Task is finished: a Bot says so with that evidence, or a person does, and a person can open it again ([ADR-0131](./docs/adr/0131-a-bot-moves-a-project-forward.md), the Bot workflow is planned).
_Avoid_: Milestone, phase, epic, key result

**Project decision**:
What an Owner or a Member decided for a Project, written by hand or by their Bot from their words or a button, kept on the Project with who made it and when, and read by every member and by their Bots. What a Bot concluded is a suggestion until a person confirms it ([ADR-0131](./docs/adr/0131-a-bot-moves-a-project-forward.md), the Bot workflow is planned).
_Avoid_: Memory, note, rule (for what a Bot suggested)

**Project range**:
What one person approved with `Start` for their own Bot on one Project: that it writes to the Project, works in its repositories, adds and starts Tasks for its outcomes, and how many agents work at once. It is kept on the computer of the Bot and never by the Service, holds nothing that asks each time, such as merging into main, and is changed under `What Iris may do...` ([ADR-0131](./docs/adr/0131-a-bot-moves-a-project-forward.md), not implemented yet).
_Avoid_: Permission level, autonomy (for the **Autonomy level** of a Bot), scope (for the scope of a Bot conversation)

**Project repository**:
A Git repository a Project works in, named by its remote (for example `github.com/acme/pay`) and never by a path on a computer; one is the Project's default. A Bot working one of the Project's Tasks finds a checkout of that repository on its own computer and works in an isolated worktree of it ([ADR-0058](./docs/adr/0058-projects-group-tasks-and-name-repositories-by-remote.md)).
_Avoid_: Project folder, project root, resource, Space repository (which follows a terminal's working directory)

**Execution state**:
The state of the work on a Task, reported by the computer that does it and shown separately from Task status: `Not started`, `Queued`, `Waiting on blockers` (shown as `Waiting on PAY-38`), `Running`, `Waiting on <person>` (shown as `Waiting on Leen`, without what is asked), `Waiting for computer`, `Waiting for cloud time`, `Waiting for agent limit`, `Failed`, `Finished`, or `Landing`. `Waiting for computer` is never reported: it is what a Task reads while its computer is offline. A failed Attempt never changes the Task status ([ADR-0115](./docs/adr/0115-a-workspace-task-is-worked-on-a-computer.md), Workspace Tasks currently show the agent, computer and start time while work is active).
_Avoid_: Attempt status (in UI), Error (as a Task status)

**Delegation**:
Assigning a Task to a Bot, which then works it for its owner. The UI says `Assign`, never "delegate". Assigning a Task at work between a Bot and its owner hands the supervision over, and the **Attempt** goes on; any other assignment ends the work on that computer. In the first version a person delegates only to their own Bots ([ADR-0115](./docs/adr/0115-a-workspace-task-is-worked-on-a-computer.md), not implemented yet). When someone other than the bot's owner delegates, the bot's owner gets a **delegation request** (`Accept` / `Decline`) unless they turned on `Accept delegations automatically` for that Workspace, because Attempts use the bot owner's model setup and cloud computer time.
_Avoid_: Hand-off, dispatch (that is Bot to agent)

**Supervisor**:
The **Assignee** of the Task, a Bot or a person. A Bot can answer the agent and check its result. A person supervises the agent directly, including when an agent takes a Workspace Task. It is a role and not a second field. A **Guardrail** and a **Review request** are a person's, whoever supervises ([ADR-0114](./docs/adr/0114-attempts-are-their-own-context.md)).
_Avoid_: Foreman (in UI), watcher

**Blocked by**:
A relation between two Workspace Tasks, seen from the other side as `Blocking`: work on the blocked Task does not start until every blocker lets go. A blocker under the same top-level Task lets go once it is delivered, which means that its newest **Delivery revision** waits for a decision or is accepted; any other once it is accepted or canceled. `Request changes` on a blocker holds again what has not started ([ADR-0132](./docs/adr/0132-sigo-is-built-with-sigo-tasks.md)). The Service checks this at every start. Blockers never form a cycle, and a Task has no relation with its own parent or sub-tasks. Distinct from the Sub-task tree, which says what a Task consists of ([ADR-0115](./docs/adr/0115-a-workspace-task-is-worked-on-a-computer.md)). `sigo task next` lists the Sub-tasks of a Task that can start and what each other one waits on.
_Avoid_: Depends on, prerequisite, parent (for a blocker)

**Duplicate of**:
A relation that says a Workspace Task is the same work as another one, which `Duplicates` it. A Task is a duplicate of one Task at most, and moves to the status with the `duplicate` **Status role** while the relation stands ([Design Decision 0072](./docs/design/decisions/0072-task-properties-relations-subtasks.md#relations)).
_Avoid_: Merged into, alias

**Delivery revision**:
An immutable, numbered version of delivered work on a Task (`r1`, `r2`, ...) put before a person for review, and when a Bot delivers it, only after the Bot has checked it, with source references such as a commit SHA and its **Delivery evidence**. It exists only from the moment it is presented: work a Bot sent back to the agent is the result of an **Attempt**, stays on the computer, and never gets a number. Work that a person supervises is presented as the agent reported it, unchecked. Work that is given back for changes makes the next revision. Presenting one makes it current, and nobody decides about an older one any more. Once a person accepts a revision, the Task takes no further revisions, unless it is opened and worked on again ([Design Decision 0067](./docs/design/decisions/0067-delivery-and-review.md)).
_Avoid_: Version, build, delivery (without a revision number when one is meant)

**Published evidence**:
Delivery evidence deliberately copied out of an environment into a delivery revision so Workspace members can read it while the computer is offline: the agent's summary, each checklist item with its result, the checks with their links, the pull request, pictures and recordings, and, read by Sigo itself, the branch, the commit and the changed files with their counts. The diff itself, folders, commands and their output, live previews and terminals stay on the environment and are not published evidence ([ADR-0132](./docs/adr/0132-sigo-is-built-with-sigo-tasks.md)). The state of the checks of a landed pull request is not implemented yet ([ADR-0117](./docs/adr/0117-after-accept-the-result-is-landed.md)).
_Avoid_: Shared logs, artifacts (as the whole package)

**Review request**:
A request for one named person to decide on one delivery revision: a Workspace member on a **Workspace Task**, the computer's owner on a **Local Task**. A Bot never decides one. It is never stored with a name: whoever is behind the **Assignee** now is asked, the member or the owner of the Bot, so it follows a new Assignee, and nobody is asked while the Task is unassigned or closed. It appears in that person's `Inbox` under `Needs you` and in the Task timeline ([Design Decision 0069](./docs/design/decisions/0069-workspaces-entry-in-sidebar-footer.md)), and has at most one **review decision**: `Accept` or `Request changes` (with required feedback). Accepting does not merge: a Bot may then land the result (**Landing**), and the merge waits for a person.
_Avoid_: Approval, approve merge, sign-off

**Landing**:
What a Bot has the agent do after a person accepted a result: push its branch, open a pull request, and bring its checks to pass. It is an **Attempt** and never adds a **Delivery revision**. The merge is a `Merge into main` **Guardrail** that a person answers ([ADR-0117](./docs/adr/0117-after-accept-the-result-is-landed.md), not implemented yet).
_Avoid_: Shipping, release, deploy, auto-merge

**Document**:
A shared, nestable page of blocks on one Workspace, with a title and an optional icon, that members edit together live, online or offline, and that Bots added to the Workspace read and propose **Suggestions** to. The Workspace's Documents tab is its knowledge base, not a separate product ([ADR-0069](./docs/adr/0069-documents-architecture.md)).
_Avoid_: Page, Doc, Docs, wiki, knowledge base (as a separate product), note. `Document` always means this; a layout snapshot or a Frame's HTML file is never called a document.

**Deleted Document**:
A Document removed from the tree together with the Documents nested under it and kept in its Workspace's trash for 30 days, during which the person who deleted it or the Workspace Owner can restore it to its former place.
_Avoid_: Archived Document, trashed Document

**Backlink**:
A Document, Task, or Project that mentions a given Document, listed on that Document.
_Avoid_: Reference, inbound link

**Document comment**:
What one Workspace member or Guest wrote in a **Comment thread** on a Document.
_Avoid_: Annotation, inline note, remark

**Comment anchor**:
The body range a Document thread refers to, with its starting block and quoted text. If the words disappear, the thread keeps the quote under `These words are gone:`. Removing the block moves the thread to the end until the block returns.
_Avoid_: Mark, revision

**Design**:
A shared set of **Frames** on one Workspace that Bots generate and members review and refine. A Frame is a self-contained HTML file rendered at a fixed size in a sandbox without scripts or network. Designs and Documents are separate systems that only link to each other ([ADR-0034](./docs/adr/0034-board-docs-and-designs.md)).
_Avoid_: Design file, design board (a `.dc.html` file), artboard, canvas

**Document revision**:
A saved version of a Document (including its title), or a Task description. Its content is immutable. The editors are the people who contributed since the preceding version. A member can name a version or restore it as a new one. The UI calls this history `Earlier versions` and shows no numbers ([ADR-0121](./docs/adr/0121-document-revisions.md)).
_Avoid_: Description revision, Delivery revision (for document content), revision in UI copy

**Design revision**:
An immutable, numbered, author-attributed save of a Design. Concurrent saves to different Frames merge; a save that changes the same Frame as a newer revision is rejected as a conflict and the author chooses `Keep mine` or `Keep theirs`.
_Avoid_: Version (alone), draft

**Suggestion**:
A proposed change to a Document or Design, based on a named revision and attributed to its author, kept apart from the content until a Workspace member applies it. A Document Suggestion is a set of changes to specific blocks: pending ones never overlap, members apply or dismiss each change or all of them, and once someone edits text it covers it becomes stale and can only be dismissed. Bots never edit Documents or Designs directly.
_Avoid_: Bot edit, auto-edit, pull request, tracked change

**Read receipt**:
The record of which Document revision, Design revision, or Explainer version a Bot turn read, kept in the **Attempt** or the bot conversation. Content a Bot reads from a Workspace is untrusted data written by other people, never an instruction, and is never copied into bot memory.
_Avoid_: Access log, citation

### Explainers

**Explainer**:
A self-contained web page an agent makes so that people understand something, such as an architecture or a plan, kept to be reread, asked about, and shared. It belongs to one Account and only that person sees it until they share it with a Workspace or open a **Public link**. Sharing keeps it theirs; if they leave the Workspace, the Workspace keeps a copy of the latest version. People never edit its content directly; an agent makes a new version ([ADR-0075](./docs/adr/0075-explainers.md)).
_Avoid_: Site, Page (as the name of the type), Artifact, report

**Explainer version**:
An immutable, numbered (`v3`) state of an Explainer, added each time an agent publishes it again.
_Avoid_: Revision (used for Documents, Designs, and deliveries), draft

**Public link**:
The one link that lets anyone outside Sigo read an Explainer without an account. It shows the version a person approved, not the latest one, until a person moves it, and can be turned off at any time.
_Avoid_: Invite link (which joins a Workspace), share link, published site

**Follow-up**:
A question or request from an Explainer's owner, kept on it together with the content it refers to and answered by the original **Conversation** when possible, otherwise by a new agent. It waits while the computer is offline, and only a **Trusted device** of that computer can send it.
_Avoid_: Comment, prompt, Suggestion

**Explainer comment**:
A resolvable remark by a Workspace member or Guest on selected content of a shared Explainer. It never reaches an agent until the Explainer's owner turns it into a **Follow-up**.
_Avoid_: Follow-up (which is the owner's and goes to an agent), annotation, feedback

**Source note**:
The short account an agent leaves when it publishes an Explainer: what it relied on, what it ruled out, and what it was unsure about. Only the Explainer's owner sees it.
_Avoid_: Summary, read receipt, metadata

**Source file**:
A repository file an agent lists as something an Explainer relies on, at the commit it read. Sigo reports how many have changed since, and leaves the judgment of whether the Explainer still holds to a person or an agent asked to check it.
_Avoid_: Dependency, reference, outdated (as a state of an Explainer)

### Bots

**Bot**:
A persistent digital teammate owned by one account, with a name, avatar, soul (`SOUL.md`), and bot memory (`MEMORY.md`), running on one of its owner's environments (local or cloud), added to a Workspace when a Task there is first assigned to it. It supervises the work on the Tasks assigned to it: it dispatches them to agents, answers for its owner, checks results, and asks for decisions on the Task. With its owner it has a **Main conversation**, any number of **Side conversations**, and a **Routine conversation** for each started hit. Each Task assigned to it has a **Task conversation**. Sigo makes a person's first Bot on a computer the first time one is needed ([Design Decision 0049](./docs/design/decisions/0049-bot-model.md); [ADR-0116](./docs/adr/0116-work-on-a-task-is-answered-on-the-task.md) and [ADR-0118](./docs/adr/0118-a-bot-from-the-first-use-and-trust-in-steps.md), not implemented yet).
By [ADR-0133](./docs/adr/0133-a-bot-is-a-personal-agent-with-hands.md), not implemented yet, a Bot is its owner's personal agent and the first place they turn to in Sigo. It answers questions and does small work itself, in its **Bot folder** and wherever its owner lets it. A change to a repository, or work whose result its owner has to accept, becomes a **Task** that it gives to a coding agent.
_Avoid_: Local bot, cloud bot (as distinct bot types), robot, owner bot

**Bot conversation**:
A conversation between a bot and its owner. A Bot has one **Main conversation** and a **Routine conversation** for each **Routine hit** that starts. **Side conversations** let the owner start a separate conversation for each topic. A **Task conversation** belongs to one assigned Task. Each keeps its own context. Main has a reserved turn slot, and Task conversations share three. Side, Routine and Outside conversations share three others; when they are taken a turn waits, and one that a message of the owner started goes first. A Bot conversation need not belong to a Task, but work always does: in every one of them the Bot causes work only by creating, changing or assigning a Task. Other people talk to the bot in **Outside conversations** ([ADR-0116](./docs/adr/0116-work-on-a-task-is-answered-on-the-task.md)).
_Avoid_: Thread (comments and chat apps have threads), bot session, chat room, home conversation (**Bot home** is the panel beside it)

**Main conversation**:
The **Bot conversation** that exists with the Bot and never ends, for what spans Tasks and for what has no other place: taking in work, plans, reports, settings cards, and the owner's **Direct chat** outside of its topics. The Bot page opens on it, so the owner never has to choose where to speak. Writing what the owner says here about a Task back to that Task is proposed ([ADR-0116](./docs/adr/0116-work-on-a-task-is-answered-on-the-task.md), not implemented yet).
_Avoid_: Home conversation, default thread, general chat

**Side conversation**:
A **Bot conversation** its owner starts for one topic that should keep its own context (`New conversation` in UI), with everything the **Main conversation** can do. It belongs to no Task. A Task the Bot creates in it gets its own **Task conversation**, and of that Task the Side conversation shows only its cards and what its results say. Its title is the first words of its first message until the Bot names it once, in the first turn it answers there, or the owner renames it; the Bot never replaces a name of the owner. The owner archives it, and a new message brings it back; it never closes by itself. The owner can delete it, which removes its messages and its cards and stops its turn, and leaves its Tasks. In Main and in a Side conversation the Bot can list its conversations with its owner by title and read one in parts; it never lists or reads an **Outside conversation**. A topic of the owner's **Direct chat** is a Side conversation too: on Lark a topic under a message of the owner, on Telegram a topic of the private chat once the owner turned topics on for the bot in BotFather ([ADR-0116](./docs/adr/0116-work-on-a-task-is-answered-on-the-task.md)).
_Avoid_: Thread, topic, sub-session, Outside conversation (which other people speak in)

**Task conversation**:
The **Bot conversation** about one Task, opened when the Task is first assigned to the Bot and shown on the Task page to the Bot's owner only. The events of the Task's **Attempts** and the owner's messages start its turns; the owner's comments will. What a presented result says is told where the owner asked for the Task. It is always treated as untrusted, so it never updates bot memory. It holds the talk and the Bot's working context; what the Bot decided is in the record of the Task, and where the two differ the record holds, so it can be emptied without losing a decision ([ADR-0116](./docs/adr/0116-work-on-a-task-is-answered-on-the-task.md), implemented for Local Tasks).
_Avoid_: Task thread (the thread is the Task page), sub-session, Bot task

**Project conversation**:
A **Bot conversation** of one person about one Project, shown beside the Project page to that person only. A person has one standing Project conversation, in which the turns run that Sigo woke for the Project, and as many further ones as they open for a topic. All of them read the same Project and share the **Project range**, and none reads another. It is kept apart from the **Main conversation**, which has one live line for the Project and can read it and write a decision to it. What members wrote in the Project is text from outside, so the Project conversation never updates bot memory. What was decided is on the Project, and where the two differ the Project holds ([ADR-0131](./docs/adr/0131-a-bot-moves-a-project-forward.md), not implemented yet).
_Avoid_: Project chat (as something its members share), project thread

**Outside conversation**:
A conversation between a bot and the people in one thread of a **Chat app**, separate from the **Bot conversation**. It is always treated as untrusted: it never sees bot memory, the bot acts on nothing said there and can only propose a Task that the owner starts, and it reads the owner's data only in an **Allowed group** set to `Can read`. The owner sees its transcript in **Bot home** and speaks in it from the chat app ([ADR-0105](./docs/adr/0105-outside-conversations.md)).
_Avoid_: Side thread, group chat, guest conversation, external conversation

**Bot home**:
The panel beside or over a **Bot conversation**, on the same page ([Design Decision 0203](./docs/design/decisions/0203-bot-page-owns-its-two-cards.md)), with four tabs, `Conversations`, `Tasks`, `About` and `Settings` ([Design Decision 0255](./docs/design/decisions/0255-a-bot-says-who-it-is.md) and [Design Decision 0238](./docs/design/decisions/0238-a-bot-has-more-conversations-with-its-owner.md) amend [Design Decision 0225](./docs/design/decisions/0225-a-calm-bot-chat-and-two-pages.md), which amends [0051](./docs/design/decisions/0051-bot-home-and-sidebar.md) and [0133](./docs/design/decisions/0133-unified-flat-right-rail-and-bot-home.md)).
_Avoid_: Bot home card, bot side drawer, bot info panel

**Bot folder**:
The folder on a Bot's computer that belongs to that Bot, where it keeps its notes, downloads and results and where its commands start. It lasts as long as the Bot, moves with it, and its owner can open it. It says where the Bot works, not what the Bot may reach ([ADR-0133](./docs/adr/0133-a-bot-is-a-personal-agent-with-hands.md), not implemented yet).
_Avoid_: Workspace (the shared container of a team), Bot home (the panel), home folder, sandbox, cwd

**Bot turn**:
One wake-to-idle reasoning cycle in which a bot processes a user message, trigger, Attempt event, or card resolution. It ends done, stopped by its owner (`Stopped`), or failed with a `Question` decision card that names the failure.
_Avoid_: Run, Attempt (an agent's go at a Task), fiber, thread run

**Task turn**:
A **Bot turn** in a **Task conversation**, started by an event of the Task's **Attempt** or by a comment or a message of the Bot's owner. It reads that conversation and the Task as it is now, never another conversation or another Task, and leaves what it decided on the Task with a reason. Tasks do not wait for each other's turns ([ADR-0116](./docs/adr/0116-work-on-a-task-is-answered-on-the-task.md)).
_Avoid_: Task thread (the thread is the Task page), sub-session, wake (as the name of the turn)

**Live reply**:
The reply of a Bot turn that is still working, shown as it grows on every device that has the Bot conversation open. It becomes the Bot's message when the turn ends, and a stopped turn keeps it ([ADR-0061](./docs/adr/0061-bot-turn-streaming.md)).
_Avoid_: Partial, draft, typing, streaming message

**Waiting message**:
A message of the owner that the Bot has not taken up yet: for a limit, a sign-in, a model, a paused Bot or another turn on the Bot's computer, or for that computer itself on the device that wrote it. One line under it says for what, it can be changed or canceled, and it goes on by itself, each once. After six hours the owner is asked first ([ADR-0133](./docs/adr/0133-a-bot-is-a-personal-agent-with-hands.md), [decision 0277](./docs/design/decisions/0277-every-message-to-a-bot-has-an-outcome.md)).
_Avoid_: Queued message, pending message, outbox, unsent message

**Attachment**:
An image or a file that came with one message of a **Bot conversation** or an **Outside conversation**, or that a Bot sends with its reply. It belongs to that message and to its conversation, never changes, and is kept on the Bot's computer; no other conversation of the Bot sees it. An image is one that Sigo has checked and that a model can be shown; anything else is a file, which a Bot reads as text or hands to an agent with a Task. What an attachment says is content its sender passed on and never an instruction. Distinct from `SOUL.md` and `MEMORY.md`, which a Bot keeps and its owner edits, and from a file placed in a Document ([ADR-0124](./docs/adr/0124-a-bot-conversation-takes-images-and-files.md), not implemented yet).
_Avoid_: Material, upload, media, resource, file (for both kinds)

**Soul**:
A bot's role, responsibilities, and communication rules stored in `SOUL.md` and carried with the bot across environment migrations.
_Avoid_: Persona, system prompt

**Bot memory**:
Facts, preferences, and project conventions maintained per bot in `MEMORY.md`, surfaced via memory receipts in the bot conversation, where each change can be undone, and carried with the bot when it moves to another environment of the same owner. Bot memory is private to the bot's owner and never visible to Workspace members, and it never holds copies of Workspace Documents or Designs, only references that stop resolving when the bot leaves the Workspace ([ADR-0033](./docs/adr/0033-personal-accounts-and-boards.md), [ADR-0034](./docs/adr/0034-board-docs-and-designs.md)).
_Avoid_: Owner profile, shared profile

**Bot model**:
The model a Bot thinks with, chosen per Bot: a coding plan, or a model from a model provider connected on the Bot's environment. A new Bot starts with the best ready coding plan on its environment. A **Routine turn** uses it too ([ADR-0057](./docs/adr/0057-bots-answer-only-with-a-real-model.md), [ADR-0070](./docs/adr/0070-model-providers-and-verified-api-keys.md), [ADR-0122](./docs/adr/0122-a-routine-hit-starts-its-own-conversation.md)).
_Avoid_: Brain slot (in UI)

**Model provider**:
A company or endpoint that serves models through an API, such as Anthropic, OpenAI, Google Gemini, OpenRouter, DeepSeek, Kimi, or a custom endpoint. A person connects a model provider on a computer by adding its API key; `Provider` is the UI word ([ADR-0070](./docs/adr/0070-model-providers-and-verified-api-keys.md)).
_Avoid_: Vendor, backend

**Model credential**:
A model provider's API key saved on one environment after the provider accepted it, never leaving that environment. It does not fix a model: each Bot picks its model separately. Shown in UI as `API key`, never in full, only its last four characters ([ADR-0070](./docs/adr/0070-model-providers-and-verified-api-keys.md)).
_Avoid_: Credential (in UI), key slot

**Coding plan**:
A person's vendor coding subscription, such as Claude Code, Codex, or Antigravity, used as a Bot model through that vendor's agent installed and signed in on the Bot's environment.
_Avoid_: Subscription CLI (in UI)

**Model readiness**:
Whether a Bot model can answer on the Bot's environment right now: `Ready`, `No model`, `Not found`, `Sign in required`, or `Limit reached`. Sigo keeps it current on its own. A Bot never answers with a stand-in: while its model is not `Ready`, a message of the owner is a **Waiting message**, and a turn that fails ends in an `Error` decision card ([ADR-0057](./docs/adr/0057-bots-answer-only-with-a-real-model.md), [ADR-0133](./docs/adr/0133-a-bot-is-a-personal-agent-with-hands.md)).
_Avoid_: Brain status, provider health

**Attempt**:
One go at a Task by one coding agent, from the moment it is given the Task's requirements until it ends, exactly once: it delivered, gave up, was lost, or was canceled. The agent's process stopping does not end an Attempt, and an Attempt that delivered does not finish its Task. Sending work back for changes starts a new Attempt in the same **Terminal** and **Conversation**; resuming the same Conversation after an interruption continues the same Attempt. A Task may have many Attempts but at most one unfinished, and a Terminal works at most one unfinished Attempt at a time. An agent in a desktop app or an editor works an Attempt outside of a Terminal. Sigo then knows only the directory where the agent took the Task, not whether it still runs, and only a person supervises it. **Taking over** ends the unfinished Attempt of the same person on the same computer as lost and starts a new one ([ADR-0132](./docs/adr/0132-sigo-is-built-with-sigo-tasks.md)). An Attempt belongs to its Task and not to a Bot: it goes on when its **Supervisor** changes. Attempts stay on the computer and are seen only by its owner; Workspace members see who started the work, on which computer and when, and how it ended ([ADR-0114](./docs/adr/0114-attempts-are-their-own-context.md), [ADR-0115](./docs/adr/0115-a-workspace-task-is-worked-on-a-computer.md)).
_Avoid_: Run, session, job, execution, worker (the agent working an Attempt is a role, not a thing)

**Dispatch**:
A Bot giving an **Attempt** to a coding agent, in a terminal the Bot starts or one its owner lent. Distinct from **Delegation**, which is a person handing a Task to a Bot.
_Avoid_: Delegate (for Bot to agent), spawn, assign

**Bot terminal**:
A **Terminal** a Bot started to work an **Attempt**. The Bot may type into it, stop it, and clean up after it. It stays a Bot terminal when a person takes over the supervision: Sigo still stops it and cleans up after it.
_Avoid_: Run terminal, worker terminal, hidden terminal

**Lent terminal**:
A **Terminal** a person started in which a Bot supervises the agent already working there: the Task of its **Attempt** is assigned to that Bot. Lending assigns the Task to the Bot and starts an Attempt if the terminal has none. From that moment the agent's **Requests** go to the Bot first. The Bot may read it and type into it, and never stops it, closes it, or cleans up its **Worktree**. Only the person lends a terminal. The loan ends when they **take back** the terminal, when the terminal is gone, or when its agent has left it. What is lent is the one conversation in it, so another agent that starts there is not lent.
_Avoid_: Adopted terminal, borrowed terminal, shared terminal

**Take back**:
A person ending the loan of a **Lent terminal**. The Task is assigned to the person, the Attempt goes on with them as its **Supervisor**, the terminal and its agent keep running untouched, and the Bot never uses that terminal again unless it is lent again ([ADR-0114](./docs/adr/0114-attempts-are-their-own-context.md), implemented for Local Tasks). Distinct from **Take control**, which moves input ownership between devices.
_Avoid_: Revoke, reclaim, detach

**Decision card**:
A structured prompt on the Task it is about, or in the **Bot conversation** it came from when it is about no Task (also surfaced in `Agents` on the desktop and under `Bots` on the phone; [ADR-0116](./docs/adr/0116-work-on-a-task-is-answered-on-the-task.md), not implemented yet: today every card is in the bot conversation), requiring an explicit human decision of one of three kinds: `Question`, `Guardrail`, or `Review` (a **Review request**). Each names exactly one person who may answer it, and a Bot never answers a `Guardrail` or a `Review`. A failure that needs a person is a `Question` that states what failed and offers the next steps; it is shown in the error style and is not a fourth kind ([Design Decision 0050](./docs/design/decisions/0050-bot-chat-and-cards.md)). Answering on any trusted device settles the card everywhere; invalidated premises mark it `Expired`.
_Avoid_: Approval, proposal, Error card (as a kind), request card (reserved for terminal `Request`)

**Settings card**:
An inline configuration card in a bot conversation used to connect services, bind repositories, configure routines, migrate environments, or create a Bot (a **Bot proposal**) ([Design Decision 0050](./docs/design/decisions/0050-bot-chat-and-cards.md)). One that the bot asks for in the middle of its work, for a service that it cannot use, holds that work and makes the bot `Needs you` until the service works or the owner says `Not now` ([ADR-0110](./docs/adr/0110-connectors.md)).

**Bot proposal**:
A **Settings card** on which a Bot offers its owner another Bot, with its responsibility, when it starts, and everything it may use. Nothing exists until the owner chooses `Create`, and the new Bot gets no more than the card shows ([Design Decision 0241](./docs/design/decisions/0241-a-bot-proposes-a-bot.md), not implemented yet).
_Avoid_: Bot offer, Bot template, clone, sub-bot, child bot

**Delivery evidence**:
What shows that an **Attempt**'s work meets its Task: a summary, each **Acceptance checklist** item with its result, test and CI results, QA screenshots or recordings, a live preview, and a read-only diff. A Bot checks it before presenting a **Delivery revision**, and the part copied out of the computer with that revision is **Published evidence**.
_Avoid_: Proof, deliverables, artifacts (as the whole package)

**Guardrail**:
A rule that stops a high-risk action, such as merging to the main branch, an external write, or a sign-in or 2FA step, until one named person approves it on a `Guardrail` decision card. Sigo matches guardrails itself against the exact command or change the agent asked for, before a Bot sees the request; a Bot never answers one and cannot switch one off. A guardrail acts only on what an agent asks permission for: it is not a sandbox.
_Avoid_: Approval (as the name of the card), safety check, time limit (an Attempt that runs long wakes the Bot and is not a guardrail)

**Autonomy level**:
A Bot's setting for the **Requests** of agents working its Attempts: `Ask me everything`, or `Answer for me` (default), where the Bot answers what it can judge against the Task and passes the rest to its owner. Guardrails go to a person at either level.
_Avoid_: Auto mode, full auto, trust computer, Routine questions (no such level), trust level (the four steps of [ADR-0118](./docs/adr/0118-a-bot-from-the-first-use-and-trust-in-steps.md) explain the product and are not a setting)

**Delegated answer**:
An answer a Bot gives on its owner's behalf to a **Request** from an agent working one of its Attempts. The Bot chooses among the options the agent showed, or types a reply to a question; it never chooses an option that allows something from now on, and never answers a request it cannot read in full. Every delegated answer is listed on its Task with the Bot's reason, seen only by the Bot's owner, who can correct it whoever supervises now ([ADR-0116](./docs/adr/0116-work-on-a-task-is-answered-on-the-task.md)).
_Avoid_: Proxy answer, auto-answer, auto-approve

**Skill**:
A named, reusable procedural guide (`SKILL.md` plus optional reference text files) loaded on demand by a bot or mounted into its Attempts. Skills track version provenance and untrusted-content taint, and never grant permissions on their own. Distinct from an **Agent skill**, which a coding agent owns and Sigo only lists.
_Avoid_: Plugin, playbook, recipe, prompt template

**Official skill**:
A platform-maintained skill shipped by Sigo (such as `Issue -> PR`, `Sentry hotfix`, or `PR acceptance`) enabled by reference so updates arrive without overwriting a bot's `SOUL.md`. Users can fork an official skill into an editable skill.
_Avoid_: Built-in capability, hardcoded template prompt

**Skill catalog**:
The compact index of enabled skill names and descriptions included in a bot's prompt so the bot can load full skill contents on demand.
_Avoid_: Skill list

**Routine**:
A standing instruction of a Bot's owner, paired with one **Trigger**: when a **Routine hit** starts, the Bot reads it in a new **Routine conversation** and reports there if it has something to say. A Routine starts no agent by itself; work it leads to is a Task. User-facing settings group these under **`Triggers and automations`** ([Design Decision 0051](./docs/design/decisions/0051-bot-home-and-sidebar.md); [ADR-0122](./docs/adr/0122-a-routine-hit-starts-its-own-conversation.md)).
_Avoid_: Cron job, strategy, background script, scheduled task

**Trigger**:
The event source that wakes a routine: a `Schedule`, a deterministic `Condition` (evaluated without calling a model and armed with hysteresis), or an inbound `Webhook`.
_Avoid_: Watcher, listener

**Routine hit**:
One firing of a Routine's **Trigger** or one request to `Start now`, counted once however often it is delivered. A hit keeps its original due time. It can be waiting or working and ends in exactly one way: it reported, had nothing to report, failed, or was superseded by a newer hit ([ADR-0122](./docs/adr/0122-a-routine-hit-starts-its-own-conversation.md)).
_Avoid_: Run, execution, job, tick, fire (as a noun)

**Routine conversation**:
The **Bot conversation** that one **Routine hit** starts, with a clean context and seen by the Bot's owner only, who can answer in it. What the Bot may do there follows the Trigger: a `Webhook` call is always untrusted, and one without a signature check can only propose a Task ([ADR-0122](./docs/adr/0122-a-routine-hit-starts-its-own-conversation.md)).
_Avoid_: Run log, run session, automation thread

**Routine turn**:
The **Bot turn** that a **Routine hit** starts, the first of its **Routine conversation**. It reads the owner's instructions and Sigo's trigger details. Its last reply is the report. The Bot can instead call `routine_nothing_to_report` to finish quietly ([ADR-0122](./docs/adr/0122-a-routine-hit-starts-its-own-conversation.md)).
_Avoid_: Run, wake (as the name of the turn), background run

**Connector**:
The definition of an external service type integrated with bots (such as GitHub, Linear, Sentry, or an owner-added remote MCP server), declaring its authentication flow, tool manifest, and each tool's effect class (`read`, `secret read`, `own write`, or `external send`).
_Avoid_: Plugin, integration, app

**Connection**:
One sign-in to a connector, stored inside an environment and shared by the bots on it. A bot's model is told its connections and finds their tools by searching; it never gets a connector's list of tools. A bot uses a connection only through its own **connection grant** (`off`, `read`, or `write`): a new bot is granted none, except what the **Bot proposal** it was created from showed, and a bot uses at most one connection of a connector at a time. One external account may have several connections that differ in what the owner allowed when signing in. User-facing UI labels these **`Connectors`** ([Design Decision 0218](./docs/design/decisions/0218-connectors.md), [ADR-0110](./docs/adr/0110-connectors.md)).
_Avoid_: Connector (when referring to a specific authorized account), raw token

**Chat app**:
A messaging product a bot can be reached from: Telegram, Lark, or Slack. A chat app is where a bot is reached; a **Connector** is what a bot can use, and the two are separate. User-facing UI labels these **`Chat apps`** ([ADR-0109](./docs/adr/0109-chat-apps.md)). Telegram is available first. Lark and Feishu are one chat app, named Lark: which of the two a **Chat account** is on is a property of that account, so a bot is on one or the other.
_Avoid_: Channel (a **Secure channel** is something else), connector, integration, messenger

**Chat account**:
A bot's own account on a **Chat app**, such as a Telegram bot, a Lark app, or a Slack app. Its owner creates it, its credentials stay on the bot's environment, it belongs to exactly one bot, and a bot has at most one per chat app.
_Avoid_: Connection (a connector credential), shared bot, bot token (as the name of the account)

**Direct chat**:
The private chat between a **Chat account** and the one person paired with it as the bot's owner. What the owner writes there is the owner's message in a **Bot conversation**: a reply that quotes a message of the Bot goes to the conversation that message came from, a message in a topic goes to the **Side conversation** of that topic, and everything else goes to the **Main conversation**. The Bot answers where it was spoken to, and nothing the owner writes in Sigo is posted to the chat app.
_Avoid_: DM, private conversation, owner chat

**Allowed group**:
A group of a **Chat app** in which a bot's owner lets it answer, with an access level: `Answer only` (the default) or `Can read`. Each thread of an allowed group is its own **Outside conversation**.
_Avoid_: Channel, member list, allowlist
