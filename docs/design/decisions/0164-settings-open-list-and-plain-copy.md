---
id: 0164
title: "Settings: an open list on one surface, larger headings, light buttons, and plain copy that describes the computer, not its internals"
group: Visual (decided 2026-12-20)
date: 2026-12-20
---

# 0164 Settings: an open list on one surface, larger headings, light buttons, and plain copy that describes the computer, not its internals

> Partly superseded by [0167](./0167-settings-window-on-s2.md) (2026-12-22): the window, headings, row lines and buttons. The rule that copy describes the computer, never its internals, stays.

> Parts revised the same day by [Decision 0165](./0165-settings-rows-say-one-thing.md): row anatomy, usage bar color, two filled blocks, and copy on eight boards.

> 2026-12-20. The owner compared two Settings variants on General (S1 lighter groups, S2 open list) next to light palette A ([Decision 0162](./0162-lighter-neutral-light-palette.md)) and sidebar P2 ([Decision 0163](./0163-calmer-sidebar-spaces.md)), and chose S2. The owner then asked for the copy of every Settings row to be made clearer. Changes the look of [Decision 0143](./0143-settings-forms-clarity.md) and the status copy of [Decision 0152](./0152-this-computer-explains-itself.md). Everything else those decisions settled stays.

> Updated 2026-12-22 by [Decision 0170](./0170-one-primary-button-color.md): on Desktop and Web the primary button is filled with `fill-primary`, not `accent`.

## Background

The owner found Settings tiring and unclear, with copy, type and weight all feeling heavy. Four causes:

- **Boxes inside a box.** The dialog had a gray nav column and a content column. Inside the content column, every section was a `surface-group` card at rest elevation. Three surfaces and a shadow per section made a short page look busy, especially in light mode.
- **Headings smaller than rows.** Section labels were 13/18, the same size as row titles, so a page read as one long list. The page title was 15/20 weight 700, the only bold text on the page.
- **Heavy buttons.** Every secondary button was a `fill-regular` capsule, so a page with six buttons had six gray blobs.
- **Copy that explains the plumbing.** Rows talked about the "computer service", "system registration" and `herdr-core`. Many second lines repeated the title ("Version 0.2.0" / "Sigo is up to date."), and full stops were used unevenly.

## Decision

### The open list (S2)

- **Dialog.** 880 × 620, on `surface-pane`, behind a lighter scrim (`fill-scrim` at 55%), so Settings reads as a panel over the work rather than a takeover. Nav and content share that one surface. A 0.5px `line-hair` line separates them. The nav column is 200px and has no background of its own (`DeskSettingsNav` draws on `transparent`). Its "Settings" label is 13/18 600 `fg-muted`.
- **Page title.** 20/26, weight 600, −0.01em tracking, 32px from the left edge. The close button stays at the top right.
- **Page.** Content is at most 640px wide, aligned left, with 20px above and 32px at the sides. Sections are 36px apart.
- **Sections.** Heading 14/20 600 `fg`. An optional 12/16 `fg-subtle` description sits 4px under it. Rows follow 10px below. There is no group card: no `surface-group`, no radius, no elevation.
- **Rows.** At least 52px, with 10px top and bottom padding and 16px between content and controls. A 0.5px `line-hair` line runs above every row, including the first, flush with the heading on both sides. Title 13/18 `fg` regular. The second line is 12/16 `fg-muted` and is left out when it would only restate the title.
- **Dense lists keep 44px.** Two lists people scan keep a 44px minimum: the Shortcuts list (`DeskKeyboardSettings`, App actions, 8px padding) and the eight counts under Usage (`DeskPlanUsage`, 6px padding). Everything else on those pages, and on every other tab, uses 52px.
- **Light buttons.** A secondary button is a 26px capsule on `fill-faint` with an inset 0.5px `line` edge. Quiet, primary (`accent`) and danger buttons are unchanged and draw no edge. A danger action in a row of ordinary buttons keeps `danger` text on the light button.
- **What stays from 0143.** Controls (Switch, value menu, segmented control, preview cards), fields, one primary action per form, one-line explanations, Advanced last, destructive actions that confirm, focus rings, loading and error states, and bare icons.
- **Boards that are taller.** Appearance (720px), Plan and usage and Models (836px), and Account and devices (860px) draw the dialog taller so the whole page shows on the board. In the product the dialog is 620px tall and the page scrolls.

### General

- **This computer comes first.** It holds the status row and its one action, then 0152's explanation rows, then **Start at login** (desktop only). Start at login moves here because it is the same idea as staying online. The Startup section is gone. Updates and Advanced follow.
- **Updates.** The status row reads `Sigo 0.2.0` / `Up to date`. When an update is ready it becomes `Sigo 0.3.0 is ready`, with Release notes and the primary Restart to update. "Download updates automatically" has no second line.
- `DeskComputerService` draws the S2 rows, the new status copy and the Start at login row, which is off after Sigo is removed. `DeskComputerOffline` uses the same section style and page title.

### Copy rules

1. **Plain words from `GLOSSARY.md`.** UI copy describes the Computer and what people can do with it, never the Host daemon. Leave out the computer service, system registration, daemon and `herdr-core`. A local core is "Local core", and its state is "Connected" or "Not responding".
2. **ADR-0029.** Never "read-only". Over-limit items are "frozen", the GLOSSARY word. No "Run" as a label. The one exception is the recovery commands that `sigo doctor` prints, which 0152 copies verbatim: "Run `sigo doctor`" and the module message stay exactly as printed.
3. **No full stop on one line.** Row titles, second lines, section descriptions, helpers and one-line notes end without a full stop, even when they hold two short sentences. Text that wraps into a paragraph keeps normal punctuation: dialog bodies, empty-state bodies, callouts, alerts and multi-sentence notes.
4. **"…" means a dialog follows.** A button that opens a dialog ends in "…" (U+2026) and sets `aria-haspopup="dialog"`. Examples: Remove…, Revoke…, Change…, Choose core…, Create token…, Add phone…, Add provider…, Import…, Restore defaults…. A button that acts at once has no ellipsis: Delete on an expired token (0100), and Not me, revoke. Loading text uses the same character: "Checking connected models…".
5. **Say it once.** Drop a second line that only restates the title. Version rows read "Sigo 0.2.0", not "Version 0.2.0".
6. **Contractions and sentence case.** "Couldn't", "didn't", "it's", "you're". Headings and titles are sentence case: "Not signed in". A load error ends with "Try again", as on Models, not "Retry".
7. **Keep every setting.** Copy changes never add or remove a setting, action or behaviour. A label changes only to say the same thing more plainly.

### Copy table

General (`DeskSettingsGeneral`)

| Where                    | Before                                                                                                                                    | After                                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Section                  | Startup                                                                                                                                   | (removed; the row moves into This computer)                                                                                                                      |
| Start at login           | Start in the background at login / Keeps this computer online for your phone, with no window open                                         | Start at login / Starts in the background when you log in, with no window                                                                                        |
| Updates, current         | Version 0.2.0 / Sigo is up to date.                                                                                                       | Sigo 0.2.0 / Up to date                                                                                                                                          |
| Updates, ready           | Version 0.3.0 is ready / You have 0.2.0. Running terminals stay untouched.                                                                | Sigo 0.3.0 is ready / You have 0.2.0. Your terminals keep running                                                                                                |
| Auto-download            | Download updates automatically / Verified updates download in the background                                                              | Download updates automatically (no second line)                                                                                                                  |
| This computer, running   | Computer service is running / Sigo stays running on this computer after you quit the app.                                                 | This computer is online / Your other devices can reach it, even after you quit Sigo                                                                              |
| This computer, attention | Computer service needs attention / Try again to restore access from your other devices.                                                   | This computer needs attention / Your other devices can't reach it. Go online to try again                                                                        |
| Local core, connected    | Connected to herdr-core · 14 terminals                                                                                                    | Connected · 14 terminals                                                                                                                                         |
| Local core, down         | herdr-core not responding · start it, or choose another core                                                                              | Not responding · start it or choose another core                                                                                                                 |
| Local core buttons       | Change... · Choose core · Find again                                                                                                      | Change… · Choose core… · Find again                                                                                                                              |
| Remove Sigo row          | Stops the computer service and removes its system registration · Remove Sigo...                                                           | Stops it running in the background and disconnects your other devices · Remove…                                                                                  |
| Remove dialog body       | This stops the computer service, removes its system registration, and turns off launch at login. You can then uninstall the app as usual. | Sigo stops running in the background and won't start at login, so your other devices can no longer reach this computer. You can then uninstall the app as usual. |

This computer (`DeskComputerService`, every state; title / second line / action)

| State          | Before                                                                                                                                 | After                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| running        | Computer service is running / Sigo stays running on this computer after you quit the app. / Go offline                                 | This computer is online / Your other devices can reach it, even after you quit Sigo / Go offline                        |
| degraded       | Computer service is running / Some features need attention. Everything else keeps working. / Go offline                                | This computer is online / Some features need attention. Everything else keeps working / Go offline                      |
| offline        | Computer offline / Other devices cannot connect until you go online. / Go online                                                       | This computer is offline / Your other devices can't reach it until you go online / Go online                            |
| starting       | Starting computer service / Other devices can connect once the service is ready.                                                       | Going online / Your other devices can connect once it's ready                                                           |
| updating       | Updating this computer / Installing the computer service that matches this version of Desktop.                                         | Updating this computer / Bringing it up to date with this Desktop                                                       |
| attention      | Computer service needs attention / Try again to restore access from your other devices. / Go online                                    | This computer needs attention / Your other devices can't reach it. Go online to try again / Go online                   |
| startFailed    | Computer service needs attention / Sigo could not start on this computer. Go online to try again. / Go online                          | This computer needs attention / Sigo couldn't start on this computer. Go online to try again / Go online                |
| updateDesktop  | Desktop needs an update / The computer service is version 0.5.0 and needs a newer Desktop. Update Desktop to connect. / Update Desktop | Desktop needs an update / This computer runs Sigo 0.5.0, which needs a newer Desktop / Update Desktop                   |
| updateComputer | This computer needs an update / The computer service is version 0.1.0 and is too old for this Desktop. / Update this computer          | This computer needs an update / This computer runs Sigo 0.1.0, which is too old for this Desktop / Update this computer |
| removed        | Computer service removed / The background service and its system registration were removed. / Go online                                | Sigo was removed from this computer / It no longer runs in the background. Go online to set it up again / Go online     |
| (new row)      | (none)                                                                                                                                 | Start at login / Starts in the background when you log in, with no window                                               |

The failed-start row and the degraded module rows keep 0152's text exactly as `sigo doctor` records it.

Settings shown while the computer is not answering (`DeskComputerOffline`)

| Where         | Before                                                                          | After                                                                           |
| ------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Page title    | Settings (14/20)                                                                | Settings (20/26, as the dialog's page title)                                    |
| Updates       | Version 0.4.0 / Check for the latest Sigo desktop release.                      | Sigo 0.4.0 (no second line; Check for updates says it)                          |
| Auto-download | Download updates automatically / Verified updates download in the background    | Download updates automatically (no second line)                                 |
| Remove Sigo   | Stops the computer service and removes its system registration · Remove Sigo... | Stops it running in the background and disconnects your other devices · Remove… |

Plan and usage (`DeskPlanUsage`)

| Where                 | Before                                                                                             | After                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Usage description     | Workspaces you own and join count here. Inviting people is free; guests never count.               | Workspaces you own and join count here. Inviting people is free, and guests never count          |
| Cloud computer (Free) | Run Bots while this Mac sleeps                                                                     | Keeps Bots working while this computer sleeps                                                    |
| AI models row         | You're on {source}. Change it in Models.                                                           | You're on {source}. Change it in Models                                                          |
| Free plan line        | For one person getting started. Own one Workspace and join one more.                               | For one person getting started. Own one Workspace and join one more                              |
| Canceling note        | … Nothing is deleted: anything over Free limits turns read-only, and you choose what stays active. | … Nothing is deleted: anything over the Free limits is frozen, and you choose what stays active. |

Models (`DeskModels`)

| Where                        | Before                                                                                         | After                                                                                |
| ---------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Intro                        | Bots use a coding plan you pay for or your own API key. Keys stay encrypted on their computer. | Bots use your coding plan or your own API key. Keys stay encrypted on their computer |
| Loading                      | Checking connected models...                                                                   | Checking connected models…                                                           |
| Error                        | Couldn't load models for this computer. / Check that it is online, then try again.             | Couldn't load models for this computer / Check that it's online, then try again      |
| Empty action                 | Add provider                                                                                   | Add provider…                                                                        |
| No providers, this computer  | Nothing connected yet. Coding plans appear here once their agent is installed.                 | Nothing connected yet. Coding plans show up here once their agent is installed       |
| No providers, cloud computer | Nothing connected yet. Bots on the cloud computer need their own key here.                     | Nothing connected yet. Bots on the cloud computer need a key added here              |
| Offline computer             | Offline. Its providers show when it reconnects.                                                | Offline. Its providers show up when it's back online                                 |
| Footnote                     | Each Bot picks its model in its own settings. Routines use their Bot's model.                  | Each Bot picks its model in its own settings. Routines use their Bot's model         |

Personal access tokens (`DeskAccessTokens`)

| Where                   | Before                                                                            | After                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Intro                   | Let scripts, CI, and the `sigo` CLI sign in to your account without a browser.    | Let scripts, CI, and the `sigo` CLI sign in to your account without a browser         |
| Load error              | Could not load Personal access tokens / Check your network and try again. / Retry | Couldn't load Personal access tokens / Check your network, then try again / Try again |
| Create (empty and list) | Create token                                                                      | Create token…                                                                         |
| Token row               | Revoke                                                                            | Revoke… (Delete on an expired token stays: it acts at once)                           |
| Name helper             | What will use this token? Up to 64 characters.                                    | What will use this token? Up to 64 characters                                         |
| Expiry helper           | Expires on Mar 9, 2027.                                                           | Expires on Mar 9, 2027                                                                |

Account and devices (`DeskDevices`)

| Where                                             | Before                                                                                                              | After                                                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Signed-in account row                             | (no heading)                                                                                                        | Account heading above it, as when signed out                                                                                |
| Signed out, page and nav card (`DeskSettingsNav`) | Not Signed In                                                                                                       | Not signed in                                                                                                               |
| Get started                                       | Use Bots and reach your computers from any device. Terminals here work without an account.                          | (same, no full stop)                                                                                                        |
| Signing in                                        | Sigo opened your browser. Come back here when you are done.                                                         | Sigo opened your browser. Come back here when you're done                                                                   |
| Sign-in failed                                    | Sign-in did not finish / The browser did not return to Sigo. Check your connection, then try again.                 | Sign-in didn't finish / The browser didn't return to Sigo. Check your connection, then try again                            |
| Linked with the CLI                               | … Sign in to manage it here.                                                                                        | … Sign in to manage it here                                                                                                 |
| Server                                            | Official · accounts and relay run on Sigo's service                                                                 | Official · Sigo runs your account and relay                                                                                 |
| Server address helper                             | Starts with https:// and has no path.                                                                               | Starts with https:// and has no path                                                                                        |
| My computers footnote                             | To add a computer, sign in on it with this account. Without a screen, run `sigo computer link --device-code`.       | To add a computer, sign in on it with this account. On a computer without a screen, use `sigo computer link --device-code`. |
| Computer row                                      | Remove                                                                                                              | Remove…                                                                                                                     |
| Devices section                                   | Add phone                                                                                                           | Add phone…                                                                                                                  |
| New device notice                                 | Pixel 8 just connected through your account.                                                                        | Pixel 8 just connected through your account                                                                                 |
| Device row                                        | Revoke                                                                                                              | Revoke…                                                                                                                     |
| New-device approval                               | New devices must match a short code here before they connect. / Devices signed in to your account connect directly. | (same, no full stops)                                                                                                       |
| Remove error                                      | Could not remove the computer. Check your network and try again.                                                    | Couldn't remove the computer. Check your network, then try again.                                                           |

Shortcuts (`DeskKeyboardSettings`)

| Where              | Before                                                                                                                                                                                       | After                                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Footnote, desktop  | Hide, quit, edit, and window menu actions are managed by the desktop app.                                                                                                                    | Hide, quit, edit, and window menu actions stay with the desktop app                                                                                                                      |
| Footnote, web      | Tabs, windows, address bar, printing, and browser zoom are managed by the browser.                                                                                                           | Tabs, windows, address bar, printing, and browser zoom stay with the browser                                                                                                             |
| Copy on select     | Selecting text in a terminal copies it. Applies to this app only.                                                                                                                            | Selecting text in a terminal copies it, in this app only                                                                                                                                 |
| Backup and restore | Keyboard settings for this device and host · Import... · Restore defaults...                                                                                                                 | Keyboard settings for this device and computer · Import… · Restore defaults…                                                                                                             |
| Restore dialog     | Default shortcuts come back for this device and host, …                                                                                                                                      | Default shortcuts come back for this device and computer, …                                                                                                                              |
| Recorder           | Waiting for a combination...                                                                                                                                                                 | Waiting for a combination…                                                                                                                                                               |
| Recorder helpers   | Press a combination. Tab leaves the recorder; Escape cancels. · Recorded by physical position. · Resolve the conflict below before saving. · Confirm overriding program input before saving. | Press a combination. Tab leaves the recorder, Escape cancels · Recorded by physical position · Resolve the conflict below before saving · Confirm overriding program input before saving |
| Reserved key       | This key is reserved by the host. Choose another combination.                                                                                                                                | This key is reserved by the app (the browser, on the web). Choose another combination                                                                                                    |

Appearance (`DeskAppearance`) and the Option key row (`TerminalOptionSettings`) already met these rules: only their style changes.

### Not covered

- **Workspace settings** (`DeskWorkspaceGeneral`, `DeskWorkspaceLabels`, `DeskWorkspaceStatuses`, `DeskWorkspaceMembers`) is a separate dialog of list editors with its own cards. It keeps its frame and content until it gets its own pass. Moving only the frame left a white pane with gray cards.
- Bot home and Bot settings (0142), and the iOS and Android settings screens.

## Superseded old decisions

- [0143](./0143-settings-forms-clarity.md):
  - The section label at 13/18 with 24px between sections, and the 12px label inset. Now 14/20 headings with 36px between sections, flush.
  - `surface-group` groups (`radius-card`, `elevation-rest`) in the Settings dialog, and rows of at least 44px with dividers 12px in and no line above the first row. Now an open list of rows of at least 52px with a line above every row. Shortcuts keeps 44px.
  - `fill-regular` secondary buttons. Now `fill-faint` with a `line` edge.
  - The 960 × 680 dialog on `surface-card` with a `surface-card-dim` nav column, and the 15/20 weight 700 page title.
  - The Startup section in General. Start at login moves into This computer.
  - "Version X is ready", "Change..." and "Name..." with three dots, and Retry on a load error.
- [0080](./0080-no-welcome-sign-in-in-settings.md): the title-case `Not Signed In` on the signed-out account card. It reads `Not signed in`, in sentence case like every other Settings string.
- [0152](./0152-this-computer-explains-itself.md): the status row copy ("Computer service is running", "Computer service needs attention" and the other states in the table above). Its structure, its colours and the verbatim `sigo doctor` text stay.

## Corresponding check rules

- `pnpm tokens:check`: the boards use only tokens. `fill-faint`, `line`, `line-hair`, `surface-pane` and `fill-scrim` already exist, and nothing new is defined.
- Pending check: dialog size, section and row geometry, and button style rely on Gallery baselines and design review (`design-review`) against `DeskSettingsGeneral`, `DeskAppearance`, `DeskPlanUsage`, `DeskModels`, `DeskAccessTokens`, `DeskDevices`, `DeskKeyboardSettings`, `TerminalOptionSettings`, `DeskComputerService` and `DeskComputerOffline`.
- When implemented, unit tests should check that:
  - `desktop-computer-status.test.tsx` uses the new status copy for every state, and that no Settings string contains "service", "herdr-core", "registration" or "read-only", apart from the verbatim `sigo doctor` text;
  - every Settings button with `aria-haspopup="dialog"` ends in "…" (U+2026), and no Settings string ends in "...".
