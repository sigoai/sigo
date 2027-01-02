<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DeskShell desktop shell (DeskShell)

- Source: [DeskShell.dc.html](../DeskShell.dc.html)
- Source hash: `sha256:a2fe7248851c89bf`
- Page title: Component · Desktop shell
- Group: Shared components
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `focus` | enum | claude / zsh / dev | "claude" |
| `claudeView` | enum | terminal / chat / changes | "terminal" |
| `requestMode` | enum | options / terminal | "options" |
| `platform` | enum | desktop / web | "desktop" |
| `fullScreen` | boolean | true / false | false |
| `sidebarCollapsed` | boolean | true / false | false |
| `width` | enum | wide / medium / narrow | "wide" |
| `sidebarOver` | boolean | true / false | false |
| `keys` | enum | none / sidebar / list / command | "none" |
| `tucked` | boolean | true / false | false |
| `tabs` | enum | several / one / many / list | "several" |
| `agentSort` | enum | need / space | "need" |
| `tabCreateOpen` | boolean | true / false | false |
| `scratchRunning` | data | — | — |
| `bots` | enum | signedOut / empty / populated / localOffline / quotaExhausted / unavailable / needsFix | "populated" |
| `inboxUnavailable` | boolean | true / false | false |
| `pinned` | enum | none / mixed / many / offline / all | "none" |
| `computers` | enum | this / other / all | "this" |
| `reach` | enum | online / offline / notApproved / noneApproved / allOffline | "online" |
| `machines` | enum | none / online / opened / offline / empty | "none" |
| `computerUpdate` | enum | none / computer / app | "none" |
| `update` | enum | none / downloading / ready / available | "none" |
| `accountMenu` | boolean | true / false | false |
| `workspaces` | enum | off / solo / shared | "solo" |
| `workspacesActive` | data | — | — |
| `current` | data | — | — |
| `botSelected` | data | — | — |
| `botAdd` | data | — | — |
| `projects` | data | — | — |
| `worktree` | data | — | — |
| `panes` | data | — | — |
| `viewer` | data | — | — |
| `filesToggle` | data | — | — |
| `changeCount` | data | — | — |
| `headerEnd` | data | — | — |
| `offlineMachine` | data | — | — |
| `offlineFor` | data | — | — |
| `dimMain` | data | — | — |
| `workEmpty` | data | — | — |
| `workNotice` | data | — | — |
| `grid` | data | — | — |
| `dividers` | data | — | — |
| `diffStats` | data | — | — |
| `inbox` | data | — | — |
| `explainerEntry` | data | — | — |
| `paneProps` | data | — | — |
| `toast` | data | — | — |
| `deviceWaiting` | boolean | true / false | false |
| `computerNotice` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| focus=claude / zsh / dev, claudeView=terminal, requestMode=options / terminal, bots=signedOut, platform=desktop, fullScreen=false, sidebarCollapsed=false / true | desktop | partial | 3 |
| platform=desktop, fullScreen=true, sidebarCollapsed=false / true | desktop | partial | 0 |
| platform=desktop | desktop | partial | 2 |
| update=none / downloading / ready / available, platform=desktop | desktop | partial | 0 |
| claudeView=chat, platform=desktop | desktop | partial | 0 |
| claudeView=changes, platform=desktop | desktop | not-started | 0 |
| tabCreateOpen=true / false, platform=desktop | desktop | partial | 1 |
| bots=empty / populated / localOffline / quotaExhausted, platform=desktop, workspaces=off | desktop | partial | 0 |
| bots=unavailable / needsFix, platform=desktop | desktop | partial | 0 |
| inboxUnavailable=true / false, platform=desktop | desktop | partial | 0 |
| bots=unavailable / needsFix, platform=web | web | partial | 0 |
| computers=this / other / all, platform=desktop | desktop | partial | 0 |
| machines=none / online / opened / offline / empty, platform=desktop | desktop | partial | 0 |
| computerUpdate=none / computer / app, platform=desktop | desktop | partial | 0 |
| workspaces=solo / shared, bots=populated, platform=desktop | desktop | partial | 0 |
| accountMenu=true / false, platform=desktop | desktop | partial | 1 |
| bots=signedOut, platform=desktop | desktop | partial | 0 |
| tucked=true / false, platform=desktop, width=wide, sidebarOver=false, keys=none | desktop | partial | 0 |
| platform=web | web | partial | 3 |
| reach=online / offline / notApproved / noneApproved / allOffline, platform=web | web | partial | 1 |
| computers=other / all, platform=web | web | partial | 0 |
| width=narrow, sidebarOver=true / false, platform=web | web | partial | 0 |
| accountMenu=true / false, platform=web | web | partial | 0 |
| deviceWaiting=true / false, platform=web | web | partial | 0 |
| width=medium / narrow, platform=desktop | desktop | partial | 0 |
| width=narrow, sidebarOver=true, platform=desktop | desktop | partial | 0 |
| keys=sidebar / list, platform=desktop | desktop | not-started | 0 |
| keys=command, platform=desktop | desktop | partial | 0 |
| tabs=several / one / many / list, platform=desktop | desktop | partial | 1 |
| agentSort=need / space, platform=desktop | desktop | partial | 1 |
| pinned=none, platform=desktop | desktop | partial | 0 |
| pinned=mixed / many / offline / all, platform=desktop | desktop | not-started | 0 |
| pinned=mixed / offline, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskShell` into `docs/design/export/DeskShell/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| focus=claude, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| platform=desktop, fullScreen=true, sidebarCollapsed=false | dark | `DeskShell/platform-desktop__fullScreen-true__sidebarCollapsed-false.dark.png` |
| platform=desktop, fullScreen=true, sidebarCollapsed=false | light | `DeskShell/platform-desktop__fullScreen-true__sidebarCollapsed-false.light.png` |
| platform=desktop, fullScreen=true, sidebarCollapsed=true | dark | `DeskShell/platform-desktop__fullScreen-true__sidebarCollapsed-true.dark.png` |
| platform=desktop, fullScreen=true, sidebarCollapsed=true | light | `DeskShell/platform-desktop__fullScreen-true__sidebarCollapsed-true.light.png` |
| platform=desktop | dark | `DeskShell/platform-desktop.dark.png` |
| platform=desktop | light | `DeskShell/platform-desktop.light.png` |
| platform=desktop, update=none | dark | `DeskShell/platform-desktop__update-none.dark.png` |
| platform=desktop, update=none | light | `DeskShell/platform-desktop__update-none.light.png` |
| platform=desktop, update=downloading | dark | `DeskShell/platform-desktop__update-downloading.dark.png` |
| platform=desktop, update=downloading | light | `DeskShell/platform-desktop__update-downloading.light.png` |
| platform=desktop, update=ready | dark | `DeskShell/platform-desktop__update-ready.dark.png` |
| platform=desktop, update=ready | light | `DeskShell/platform-desktop__update-ready.light.png` |
| platform=desktop, update=available | dark | `DeskShell/platform-desktop__update-available.dark.png` |
| platform=desktop, update=available | light | `DeskShell/platform-desktop__update-available.light.png` |
| claudeView=chat, platform=desktop | dark | `DeskShell/claudeView-chat__platform-desktop.dark.png` |
| claudeView=chat, platform=desktop | light | `DeskShell/claudeView-chat__platform-desktop.light.png` |
| claudeView=changes, platform=desktop | dark | `DeskShell/claudeView-changes__platform-desktop.dark.png` |
| claudeView=changes, platform=desktop | light | `DeskShell/claudeView-changes__platform-desktop.light.png` |
| platform=desktop, tabCreateOpen=true | dark | `DeskShell/platform-desktop__tabCreateOpen-true.dark.png` |
| platform=desktop, tabCreateOpen=true | light | `DeskShell/platform-desktop__tabCreateOpen-true.light.png` |
| platform=desktop, tabCreateOpen=false | dark | `DeskShell/platform-desktop__tabCreateOpen-false.dark.png` |
| platform=desktop, tabCreateOpen=false | light | `DeskShell/platform-desktop__tabCreateOpen-false.light.png` |
| platform=desktop, bots=empty, workspaces=off | dark | `DeskShell/platform-desktop__bots-empty__workspaces-off.dark.png` |
| platform=desktop, bots=empty, workspaces=off | light | `DeskShell/platform-desktop__bots-empty__workspaces-off.light.png` |
| platform=desktop, bots=populated, workspaces=off | dark | `DeskShell/platform-desktop__bots-populated__workspaces-off.dark.png` |
| platform=desktop, bots=populated, workspaces=off | light | `DeskShell/platform-desktop__bots-populated__workspaces-off.light.png` |
| platform=desktop, bots=localOffline, workspaces=off | dark | `DeskShell/platform-desktop__bots-localOffline__workspaces-off.dark.png` |
| platform=desktop, bots=localOffline, workspaces=off | light | `DeskShell/platform-desktop__bots-localOffline__workspaces-off.light.png` |
| platform=desktop, bots=quotaExhausted, workspaces=off | dark | `DeskShell/platform-desktop__bots-quotaExhausted__workspaces-off.dark.png` |
| platform=desktop, bots=quotaExhausted, workspaces=off | light | `DeskShell/platform-desktop__bots-quotaExhausted__workspaces-off.light.png` |
| platform=desktop, bots=unavailable | dark | `DeskShell/platform-desktop__bots-unavailable.dark.png` |
| platform=desktop, bots=unavailable | light | `DeskShell/platform-desktop__bots-unavailable.light.png` |
| platform=desktop, bots=needsFix | dark | `DeskShell/platform-desktop__bots-needsFix.dark.png` |
| platform=desktop, bots=needsFix | light | `DeskShell/platform-desktop__bots-needsFix.light.png` |
| platform=desktop, inboxUnavailable=true | dark | `DeskShell/platform-desktop__inboxUnavailable-true.dark.png` |
| platform=desktop, inboxUnavailable=true | light | `DeskShell/platform-desktop__inboxUnavailable-true.light.png` |
| platform=desktop, inboxUnavailable=false | dark | `DeskShell/platform-desktop__inboxUnavailable-false.dark.png` |
| platform=desktop, inboxUnavailable=false | light | `DeskShell/platform-desktop__inboxUnavailable-false.light.png` |
| platform=web, bots=unavailable | dark | `DeskShell/platform-web__bots-unavailable.dark.png` |
| platform=web, bots=unavailable | light | `DeskShell/platform-web__bots-unavailable.light.png` |
| platform=web, bots=needsFix | dark | `DeskShell/platform-web__bots-needsFix.dark.png` |
| platform=web, bots=needsFix | light | `DeskShell/platform-web__bots-needsFix.light.png` |
| platform=desktop, computers=this | dark | `DeskShell/platform-desktop__computers-this.dark.png` |
| platform=desktop, computers=this | light | `DeskShell/platform-desktop__computers-this.light.png` |
| platform=desktop, computers=other | dark | `DeskShell/platform-desktop__computers-other.dark.png` |
| platform=desktop, computers=other | light | `DeskShell/platform-desktop__computers-other.light.png` |
| platform=desktop, computers=all | dark | `DeskShell/platform-desktop__computers-all.dark.png` |
| platform=desktop, computers=all | light | `DeskShell/platform-desktop__computers-all.light.png` |
| platform=desktop, machines=none | dark | `DeskShell/platform-desktop__machines-none.dark.png` |
| platform=desktop, machines=none | light | `DeskShell/platform-desktop__machines-none.light.png` |
| platform=desktop, machines=online | dark | `DeskShell/platform-desktop__machines-online.dark.png` |
| platform=desktop, machines=online | light | `DeskShell/platform-desktop__machines-online.light.png` |
| platform=desktop, machines=opened | dark | `DeskShell/platform-desktop__machines-opened.dark.png` |
| platform=desktop, machines=opened | light | `DeskShell/platform-desktop__machines-opened.light.png` |
| platform=desktop, machines=offline | dark | `DeskShell/platform-desktop__machines-offline.dark.png` |
| platform=desktop, machines=offline | light | `DeskShell/platform-desktop__machines-offline.light.png` |
| platform=desktop, machines=empty | dark | `DeskShell/platform-desktop__machines-empty.dark.png` |
| platform=desktop, machines=empty | light | `DeskShell/platform-desktop__machines-empty.light.png` |
| platform=desktop, computerUpdate=none | dark | `DeskShell/platform-desktop__computerUpdate-none.dark.png` |
| platform=desktop, computerUpdate=none | light | `DeskShell/platform-desktop__computerUpdate-none.light.png` |
| platform=desktop, computerUpdate=computer | dark | `DeskShell/platform-desktop__computerUpdate-computer.dark.png` |
| platform=desktop, computerUpdate=computer | light | `DeskShell/platform-desktop__computerUpdate-computer.light.png` |
| platform=desktop, computerUpdate=app | dark | `DeskShell/platform-desktop__computerUpdate-app.dark.png` |
| platform=desktop, computerUpdate=app | light | `DeskShell/platform-desktop__computerUpdate-app.light.png` |
| platform=desktop, bots=populated, workspaces=solo | dark | `DeskShell/platform-desktop__bots-populated__workspaces-solo.dark.png` |
| platform=desktop, bots=populated, workspaces=solo | light | `DeskShell/platform-desktop__bots-populated__workspaces-solo.light.png` |
| platform=desktop, bots=populated, workspaces=shared | dark | `DeskShell/platform-desktop__bots-populated__workspaces-shared.dark.png` |
| platform=desktop, bots=populated, workspaces=shared | light | `DeskShell/platform-desktop__bots-populated__workspaces-shared.light.png` |
| platform=desktop, accountMenu=true | dark | `DeskShell/platform-desktop__accountMenu-true.dark.png` |
| platform=desktop, accountMenu=true | light | `DeskShell/platform-desktop__accountMenu-true.light.png` |
| platform=desktop, accountMenu=false | dark | `DeskShell/platform-desktop__accountMenu-false.dark.png` |
| platform=desktop, accountMenu=false | light | `DeskShell/platform-desktop__accountMenu-false.light.png` |
| platform=desktop, bots=signedOut | dark | `DeskShell/platform-desktop__bots-signedOut.dark.png` |
| platform=desktop, bots=signedOut | light | `DeskShell/platform-desktop__bots-signedOut.light.png` |
| platform=desktop, width=wide, sidebarOver=false, keys=none, tucked=true | dark | `DeskShell/platform-desktop__width-wide__sidebarOver-false__keys-none__tucked-true.dark.png` |
| platform=desktop, width=wide, sidebarOver=false, keys=none, tucked=true | light | `DeskShell/platform-desktop__width-wide__sidebarOver-false__keys-none__tucked-true.light.png` |
| platform=desktop, width=wide, sidebarOver=false, keys=none, tucked=false | dark | `DeskShell/platform-desktop__width-wide__sidebarOver-false__keys-none__tucked-false.dark.png` |
| platform=desktop, width=wide, sidebarOver=false, keys=none, tucked=false | light | `DeskShell/platform-desktop__width-wide__sidebarOver-false__keys-none__tucked-false.light.png` |
| platform=web | dark | `DeskShell/platform-web.dark.png` |
| platform=web | light | `DeskShell/platform-web.light.png` |
| platform=web, reach=online | dark | `DeskShell/platform-web__reach-online.dark.png` |
| platform=web, reach=online | light | `DeskShell/platform-web__reach-online.light.png` |
| platform=web, reach=offline | dark | `DeskShell/platform-web__reach-offline.dark.png` |
| platform=web, reach=offline | light | `DeskShell/platform-web__reach-offline.light.png` |
| platform=web, reach=notApproved | dark | `DeskShell/platform-web__reach-notApproved.dark.png` |
| platform=web, reach=notApproved | light | `DeskShell/platform-web__reach-notApproved.light.png` |
| platform=web, reach=noneApproved | dark | `DeskShell/platform-web__reach-noneApproved.dark.png` |
| platform=web, reach=noneApproved | light | `DeskShell/platform-web__reach-noneApproved.light.png` |
| platform=web, reach=allOffline | dark | `DeskShell/platform-web__reach-allOffline.dark.png` |
| platform=web, reach=allOffline | light | `DeskShell/platform-web__reach-allOffline.light.png` |
| platform=web, computers=other | dark | `DeskShell/platform-web__computers-other.dark.png` |
| platform=web, computers=other | light | `DeskShell/platform-web__computers-other.light.png` |
| platform=web, computers=all | dark | `DeskShell/platform-web__computers-all.dark.png` |
| platform=web, computers=all | light | `DeskShell/platform-web__computers-all.light.png` |
| platform=web, width=narrow, sidebarOver=true | dark | `DeskShell/platform-web__width-narrow__sidebarOver-true.dark.png` |
| platform=web, width=narrow, sidebarOver=true | light | `DeskShell/platform-web__width-narrow__sidebarOver-true.light.png` |
| platform=web, width=narrow, sidebarOver=false | dark | `DeskShell/platform-web__width-narrow__sidebarOver-false.dark.png` |
| platform=web, width=narrow, sidebarOver=false | light | `DeskShell/platform-web__width-narrow__sidebarOver-false.light.png` |
| platform=web, accountMenu=true | dark | `DeskShell/platform-web__accountMenu-true.dark.png` |
| platform=web, accountMenu=true | light | `DeskShell/platform-web__accountMenu-true.light.png` |
| platform=web, accountMenu=false | dark | `DeskShell/platform-web__accountMenu-false.dark.png` |
| platform=web, accountMenu=false | light | `DeskShell/platform-web__accountMenu-false.light.png` |
| platform=web, deviceWaiting=true | dark | `DeskShell/platform-web__deviceWaiting-true.dark.png` |
| platform=web, deviceWaiting=true | light | `DeskShell/platform-web__deviceWaiting-true.light.png` |
| platform=web, deviceWaiting=false | dark | `DeskShell/platform-web__deviceWaiting-false.dark.png` |
| platform=web, deviceWaiting=false | light | `DeskShell/platform-web__deviceWaiting-false.light.png` |
| platform=desktop, width=medium | dark | `DeskShell/platform-desktop__width-medium.dark.png` |
| platform=desktop, width=medium | light | `DeskShell/platform-desktop__width-medium.light.png` |
| platform=desktop, width=narrow | dark | `DeskShell/platform-desktop__width-narrow.dark.png` |
| platform=desktop, width=narrow | light | `DeskShell/platform-desktop__width-narrow.light.png` |
| platform=desktop, width=narrow, sidebarOver=true | dark | `DeskShell/platform-desktop__width-narrow__sidebarOver-true.dark.png` |
| platform=desktop, width=narrow, sidebarOver=true | light | `DeskShell/platform-desktop__width-narrow__sidebarOver-true.light.png` |
| platform=desktop, keys=sidebar | dark | `DeskShell/platform-desktop__keys-sidebar.dark.png` |
| platform=desktop, keys=sidebar | light | `DeskShell/platform-desktop__keys-sidebar.light.png` |
| platform=desktop, keys=list | dark | `DeskShell/platform-desktop__keys-list.dark.png` |
| platform=desktop, keys=list | light | `DeskShell/platform-desktop__keys-list.light.png` |
| platform=desktop, keys=command | dark | `DeskShell/platform-desktop__keys-command.dark.png` |
| platform=desktop, keys=command | light | `DeskShell/platform-desktop__keys-command.light.png` |
| platform=desktop, tabs=several | dark | `DeskShell/platform-desktop__tabs-several.dark.png` |
| platform=desktop, tabs=several | light | `DeskShell/platform-desktop__tabs-several.light.png` |
| platform=desktop, tabs=one | dark | `DeskShell/platform-desktop__tabs-one.dark.png` |
| platform=desktop, tabs=one | light | `DeskShell/platform-desktop__tabs-one.light.png` |
| platform=desktop, tabs=many | dark | `DeskShell/platform-desktop__tabs-many.dark.png` |
| platform=desktop, tabs=many | light | `DeskShell/platform-desktop__tabs-many.light.png` |
| platform=desktop, tabs=list | dark | `DeskShell/platform-desktop__tabs-list.dark.png` |
| platform=desktop, tabs=list | light | `DeskShell/platform-desktop__tabs-list.light.png` |
| platform=desktop, agentSort=need | dark | `DeskShell/platform-desktop__agentSort-need.dark.png` |
| platform=desktop, agentSort=need | light | `DeskShell/platform-desktop__agentSort-need.light.png` |
| platform=desktop, agentSort=space | dark | `DeskShell/platform-desktop__agentSort-space.dark.png` |
| platform=desktop, agentSort=space | light | `DeskShell/platform-desktop__agentSort-space.light.png` |
| platform=desktop, pinned=none | dark | `DeskShell/platform-desktop__pinned-none.dark.png` |
| platform=desktop, pinned=none | light | `DeskShell/platform-desktop__pinned-none.light.png` |
| platform=desktop, pinned=mixed | dark | `DeskShell/platform-desktop__pinned-mixed.dark.png` |
| platform=desktop, pinned=mixed | light | `DeskShell/platform-desktop__pinned-mixed.light.png` |
| platform=desktop, pinned=many | dark | `DeskShell/platform-desktop__pinned-many.dark.png` |
| platform=desktop, pinned=many | light | `DeskShell/platform-desktop__pinned-many.light.png` |
| platform=desktop, pinned=offline | dark | `DeskShell/platform-desktop__pinned-offline.dark.png` |
| platform=desktop, pinned=offline | light | `DeskShell/platform-desktop__pinned-offline.light.png` |
| platform=desktop, pinned=all | dark | `DeskShell/platform-desktop__pinned-all.dark.png` |
| platform=desktop, pinned=all | light | `DeskShell/platform-desktop__pinned-all.light.png` |
| platform=web, pinned=mixed | dark | `DeskShell/platform-web__pinned-mixed.dark.png` |
| platform=web, pinned=mixed | light | `DeskShell/platform-web__pinned-mixed.light.png` |
| platform=web, pinned=offline | dark | `DeskShell/platform-web__pinned-offline.dark.png` |
| platform=web, pinned=offline | light | `DeskShell/platform-web__pinned-offline.light.png` |

## Shared components

- **Scrollbar** (theme={{theme}}, height={{region.thumb}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.bot}}, state={{r.mood}}, row={{r.place}}, quiet={{r.away}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.lent}}, size=14)
- **StateMark** (theme={{theme}}, state={{r.state}})
- **TabLight** (theme={{theme}}, count={{t.lightDots}}, gap=7)
- **StateMark** (theme={{theme}}, state={{t.state}})
- **StateMark** (theme={{theme}}, state={{m.state}})
- **PaneCard** (theme={{theme}}, title={{p.title}}, meta={{p.meta}}, drag={{p.drag}}, lend={{p.lend}}, status={{p.status}}, focused={{p.focused}}, solo={{p.solo}}, view={{p.view}}, chat-available={{p.chatAvailable}}, request-mode={{requestMode}}, lines={{p.lines}}, note={{p.note}}, pty-size={{p.ptySize}}, notice={{p.notice}}, fit-cols={{p.fitCols}}, exit={{p.exit}}, offline={{p.offline}}, summary={{p.summary}}, diff-stat={{p.diffStat}}, changes={{p.changes}}, changes-state={{p.changesState}}, row-focus={{p.rowFocus}}, menu={{p.menu}}, terminal-id={{p.terminalId}}, renaming={{p.renaming}}, drop={{p.drop}}, transfer={{p.transfer}}, marks={{p.marks}}, interrupted={{p.interrupted}}, on-focus={{p.onFocus}}, on-view={{p.onView}}, chat={{p.chat}}, place={{p.place}}, viewer={{p.viewer}}, tucked={{p.tucked}}, can-zoom={{p.canZoom}}, files={{p.files}}, lead={{p.lead}}, tail={{p.tail}}, siblings={{p.siblings}}, branch={{p.branch}}, more={{p.more}}, resize={{p.resize}})
- **EmptyArt** (theme={{theme}}, shape={{workEmpty.shape}})

## Token

`--accent`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-teal`, `--label-violet`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{showTrafficLights}}`
- button aria-label=“{{sidebarToggleLabel}}” aria-pressed=“{{sidebarOpen}}” type=“button” title=“{{sidebarToggleTooltip}}”
  - svg
  - if `{{toggleDot}}`
    - span role=“img” aria-label=“{{needsLabel}}”
- if `{{sidebarOpen}}`
  - aside aria-label=“Sidebar”
    - button aria-label=“Search” type=“button” title=“Search ⌘K”
      - svg
    - nav aria-label=“Bots, Spaces and agents”
      - each `{{regions}}` as `region`
        - if `{{region.thumb}}`
          - component **Scrollbar**
        - each `{{region.groups}}` as `g`
          - section aria-label=“{{g.label}}”
            - if `{{g.hasHead}}`
              - if `{{g.folds}}`
                - button aria-expanded=“{{g.expanded}}” type=“button”
                  - “{{g.label}}”
                  - “{{g.count}}”
                  - if `{{g.tail}}`
                    - span role=“img” aria-label=“{{g.tailLabel}}”
                      - svg
                  - svg
              - if `{{g.title}}`
                - “{{g.title}}”
                - “{{g.total}}”
                - if `{{g.note}}` “{{g.note}}”
              - if `{{g.filter}}`
                - button aria-label=“{{g.filter}}” type=“button” title=“{{g.filter}}”
                  - svg
                  - if `{{g.filterDot}}`
                    - span role=“img” aria-label=“{{g.filterDot}}”
              - if `{{g.addLabel}}`
                - a aria-label=“{{g.addLabel}}” title=“{{g.addLabel}}”
                  - svg
            - if `{{g.problem}}`
              - div role=“status”
                - “{{g.problem}}”
                - button type=“button” “{{g.problemAction}}”
                - if `{{g.problemNote}}`
                  - p “{{g.problemNote}}”
            - if `{{g.says}}`
              - p “{{g.says}}”
            - each `{{g.rows}}` as `r`
              - a aria-label=“{{r.name}}” aria-current=“{{r.current}}” aria-expanded=“{{r.expanded}}” title=“{{r.tip}}”
                - if `{{r.bot}}`
                  - component **MarkIcon**
                - if `{{r.img}}`
                  - img
                - if `{{r.icon}}`
                  - svg
                - if `{{r.mark}}`
                  - svg
                - if `{{r.lead}}`
                  - “{{r.lead}}”
                  - “·”
                - “{{r.name}}”
                - if `{{r.lent}}`
                  - span role=“img” aria-label=“{{r.lentLabel}}” title=“{{r.lentLabel}}”
                    - component **MarkIcon**
                - if `{{r.hover}}` “{{r.hover}}”
                - if `{{r.helpersIcon}}`
                  - svg
                - if `{{r.extra}}` “{{r.extra}}”
                - if `{{r.tail}}`
                  - span role=“img” aria-label=“{{r.tailLabel}}”
                    - svg
                - if `{{r.chevron}}`
                  - svg
                - if `{{r.state}}`
                  - component **StateMark**
                - if `{{r.isSnoozed}}`
                  - svg role=“img” aria-label=“Reminder set”
                - if `{{r.unread}}` “Unread”
              - if `{{r.hasMenu}}`
                - div role=“menu” aria-label=“{{r.name}}”
                  - each `{{rowMenu}}` as `rm`
                    - if `{{rm.rule}}`
                      - div role=“separator”
                    - button role=“menuitem” type=“button”
                      - svg
                      - “{{rm.label}}”
                      - “{{rm.note}}”
              - if `{{r.hasAdd}}`
                - button aria-label=“{{r.addLabel}}” aria-expanded=“{{r.addExpanded}}” type=“button” title=“{{r.addLabel}}”
                  - svg
              - if `{{r.retry}}`
                - button aria-label=“{{r.retry}}” type=“button” title=“{{r.retry}}”
                  - svg
    - if `{{noAccount}}`
      - button type=“button”
        - svg
        - “Sign in”
    - if `{{hasAccount}}`
      - button aria-label=“zio-314, account” aria-expanded=“{{accountOpen}}” type=“button”
        - “Z”
        - “zio-314”
      - if `{{accountMenu}}`
        - div role=“menu” aria-label=“zio-314”
          - p “zio@example.com”
          - each `{{accountRows}}` as `r`
            - button role=“menuitem” type=“button”
              - svg
              - “{{r.label}}”
    - if `{{tasksEntry}}`
      - a aria-label=“Tasks” aria-current=“{{tasksCurrent}}” title=“Tasks” → DeskTaskList
        - svg
        - if `{{tasksWait}}`
          - span role=“img” aria-label=“{{tasksWait}}”
    - if `{{updateDownloading}}`
      - button aria-label=“Downloading Sigo 0.2.0, 45%” type=“button” title=“Downloading Sigo 0.2.0, 45%”
        - svg
    - if `{{updateAvailable}}`
      - button aria-label=“Download Sigo 0.2.0” type=“button” title=“Download Sigo 0.2.0”
        - svg
    - if `{{updateReady}}`
      - button aria-label=“Restart to update to Sigo 0.2.0” type=“button” title=“Restart to update to Sigo 0.2.0. Your agents keep running” “Update”
    - button aria-label=“Settings” type=“button” title=“Settings ⌘,”
      - svg
      - if `{{settingsDot}}`
        - span role=“img” aria-label=“{{settingsDot}}”
- if `{{sidebarOver}}`
- main
  - if `{{hasTabs}}`
    - div role=“tablist” aria-label=“Tabs of {{tabSpace}}”
      - each `{{tabs}}` as `t`
        - div role=“presentation”
          - if `{{t.on}}`
            - component **TabLight**
          - button role=“tab” aria-selected=“{{t.selected}}” type=“button” title=“{{t.tip}}”
            - if `{{t.key}}` “{{t.key}}”
            - if `{{t.img}}`
              - img
            - if `{{t.glyph}}`
              - svg
            - “{{t.name}}”
            - if `{{t.state}}`
              - component **StateMark**
          - if `{{t.on}}`
            - button aria-label=“Close {{t.name}}” type=“button” title=“{{closeTip}}”
              - svg
    - if `{{hasMoreTabs}}`
      - button aria-label=“{{moreTabsLabel}}” aria-expanded=“{{moreTabsOpen}}” type=“button” title=“{{moreTabsLabel}}”
        - if `{{moreTabsTail}}`
          - svg
        - “{{moreTabsCount}}”
        - svg
      - if `{{moreTabsOpen}}`
        - div role=“menu” aria-label=“{{moreTabsLabel}}”
          - each `{{moreTabs}}` as `m`
            - button role=“menuitem” type=“button”
              - img
              - “{{m.name}}”
              - if `{{m.state}}`
                - component **StateMark**
    - button aria-label=“New in {{tabSpace}}” aria-expanded=“{{createOpen}}” type=“button” title=“{{newTip}}”
      - svg
    - if `{{createOpen}}`
      - div role=“menu” aria-label=“New in {{tabSpace}}”
        - each `{{createMenu}}` as `c`
          - if `{{c.rule}}`
            - div role=“separator”
          - if `{{c.head}}`
            - div role=“presentation” “{{c.head}}”
          - if `{{c.label}}`
            - button role=“menuitem” type=“button”
              - if `{{c.img}}`
                - img
              - if `{{c.fill}}`
                - svg
              - if `{{c.icon}}`
                - svg
              - “{{c.label}}”
              - “{{c.note}}”
    - if `{{stripFiles}}`
      - div role=“group” aria-label=“Beside the panes”
        - each `{{railTabs}}` as `v`
          - button aria-label=“{{v.label}}” aria-pressed=“{{v.pressed}}” type=“button” title=“{{v.tip}}”
            - svg
            - if `{{v.word}}` “{{v.word}}”
            - if `{{v.count}}` “{{v.count}}”
  - each `{{panes}}` as `p`
    - component **PaneCard**
  - each `{{dividers}}` as `dv`
    - div role=“separator”
    - div role=“status” aria-label=“{{dv.text}}”
      - svg
      - “{{dv.a}}%”
      - “{{dv.b}}%”
      - svg
  - if `{{hasWorkEmpty}}`
    - section aria-label=“{{workEmpty.title}}”
      - if `{{workEmpty.shape}}`
        - component **EmptyArt**
      - h2 “{{workEmpty.title}}”
      - p “{{workEmpty.detail}}”
      - if `{{workEmpty.hasPrimary}}`
        - button type=“button” “{{workEmpty.primary}}”
      - if `{{workEmpty.hasSecondary}}`
        - button type=“button” “{{workEmpty.secondary}}”
      - if `{{emptyChoices}}`
        - each `{{emptyChoices}}` as `c`
          - button type=“button”
            - if `{{c.img}}`
              - img
            - if `{{c.icon}}`
              - svg
            - “{{c.label}}”
  - if `{{notice}}`
    - div role=“status”
      - if `{{notice.busy}}`
        - svg
      - “{{notice.text}}”
      - if `{{notice.detail}}` “{{notice.detail}}”
      - if `{{notice.link}}`
        - button type=“button” “{{notice.link}}”
      - if `{{notice.other}}`
        - button type=“button” “{{notice.other}}”
      - if `{{notice.action}}`
        - button type=“button”
          - “{{notice.action}}”
          - if `{{notice.kbd}}`
            - kbd “{{notice.kbd}}”
      - if `{{notice.closes}}`
        - button aria-label=“Close message” type=“button”
          - svg

## Copy

### Template

- “Sidebar”
- “Search”
- “Search ⌘K”
- “Bots, Spaces and agents”
- “·”
- “Reminder set”
- “Unread”
- “Sign in”
- “zio-314, account”
- “Z”
- “zio-314”
- “zio@example.com”
- “Tasks”
- “Downloading Sigo 0.2.0, 45%”
- “Download Sigo 0.2.0”
- “Restart to update to Sigo 0.2.0”
- “Restart to update to Sigo 0.2.0. Your agents keep running”
- “Update”
- “Settings”
- “Settings ⌘,”
- “Tabs of {{tabSpace}}”
- “Close {{t.name}}”
- “New in {{tabSpace}}”
- “Beside the panes”
- “{{dv.a}}%”
- “{{dv.b}}%”
- “Close message”

### Script (default data and state-switched copy)

- “Bots unavailable”
- “Try again”
- “Open Settings”
- “Run sigo doctor on MacBook Pro to fix it.”
- “M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5”
- “m21 21-4.3-4.3M19 11a8 8 0 1 1-16 0a8 8 0 1 1 16 0”
- “M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 7v7M12 7v4M16 7v9”
- “M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 9h6M9 13h6”
- “M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.900a2 2 0 0 1-1.690-.900L9.600 3.900A2 2 0 0 0 7.930 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z”
- “M4 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM16 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM12 4v16”
- “M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1zM2 19h20”
- “M4 8h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM17.500 12.500h.01”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “m4 17 6-6-6-6M12 19h8”
- “M5 12h14M12 5v14”
- “M18 6 6 18M6 6l12 12”
- “M5 12h.01M12 12h.01M19 12h.01”
- “M6 4.6a2.4 2.4 0 1 0 0 4.8a2.4 2.4 0 1 0 0-4.8M6 6.1a.9.9 0 1 0 0 1.8a.9.9 0 1 0 0-1.8M6 14.4a2.6 2.6 0 1 0 0 5.2a2.6 2.6 0 1 0 0-5.2M13 7h8M13 17h8”
- “M5 4a1 1 0 1 0 0 2a1 1 0 1 0 0-2M12 4a1 1 0 1 0 0 2a1 1 0 1 0 0-2M19 4a1 1 0 1 0 0 2a1 1 0 1 0 0-2M5 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M19 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M5 18a1 1 0 1 0 0 2a1 1 0 1 0 0-2M12 18a1 1 0 1 0 0 2a1 1 0 1 0 0-2M19 18a1 1 0 1 0 0 2a1 1 0 1 0 0-2”
- “M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z”
- “M6 4a2 2 0 1 0 0 4a2 2 0 1 0 0-4M6 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4M18 6a2 2 0 1 0 0 4a2 2 0 1 0 0-4M6 8v8M18 10c0 3-3 4-6 4”
- “m9 18 6-6-6-6”
- “m6 9 6 6 6-6”
- “M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 6v6l4 2”
- “M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 4v16”
- “M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM15 4v16”
- “M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01”
- “M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 7a3 3 0 1 0 0 6a3 3 0 1 0 0-6M6.200 19c1.200-2 3.300-3 5.800-3s4.600 1 5.800 3”
- “M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5”
- “M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.730l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6”
- “M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z”
- “M20 6 9 17l-5-5”
- “M4 12h12M11 7l5 5-5 5M20 5v14”
- “M10.268 21a2 2 0 0 0 3.464 0M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742M2 2l20 20M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05”
- “M”
- “0Z”
- “needs you”
- “need you”
- “Claude Code”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZSBDb2RlPC90aXRsZT48cGF0aCBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0yMC45OTggMTAuOTQ5SDI0djMuMTAyaC0zdjMuMDI4aC0xLjQ4N1YyMEgxOHYtMi45MjFoLTEuNDg3VjIwSDE1di0yLjkyMUg5VjIwSDcuNDg4di0yLjkyMUg2VjIwSDQuNDg3di0yLjkyMUgzVjE0LjA1SDBWMTAuOTVoM1Y1aDE3Ljk5OHY1Ljk0OXpNNiAxMC45NDloMS40ODhWOC4xMDJINnYyLjg0N3ptMTAuNTEgMEgxOFY4LjEwMmgtMS40OXYyLjg0N3oiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0iZXZlbm9kZCI+PC9wYXRoPjwvc3ZnPg==”
- “Codex”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIyIDIgMjAgMjAiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNvZGV4PC90aXRsZT48cGF0aCBkPSJNOS4wNjQgMy4zNDRhNC41NzggNC41NzggMCAwMTIuMjg1LS4zMTJjMSAuMTE1IDEuODkxLjU0IDIuNjczIDEuMjc1LjAxLjAxLjAyNC4wMTcuMDM3LjAyMWEuMDkuMDkgMCAwMC4wNDMgMCA0LjU1IDQuNTUgMCAwMTMuMDQ2LjI3NWwuMDQ3LjAyMi4xMTYuMDU3YTQuNTgxIDQuNTgxIDAgMDEyLjE4OCAyLjM5OWMuMjA5LjUxLjMxMyAxLjA0MS4zMTUgMS41OTVhNC4yNCA0LjI0IDAgMDEtLjEzNCAxLjIyMy4xMjMuMTIzIDAgMDAuMDMuMTE1Yy41OTQuNjA3Ljk4OCAxLjMzIDEuMTgzIDIuMTcuMjg5IDEuNDI1LS4wMDcgMi43MS0uODg3IDMuODU0bC0uMTM2LjE2NmE0LjU0OCA0LjU0OCAwIDAxLTIuMjAxIDEuMzg4LjEyMy4xMjMgMCAwMC0uMDgxLjA3NmMtLjE5MS41NTEtLjM4MyAxLjAyMy0uNzQgMS40OTQtLjkgMS4xODctMi4yMjIgMS44NDYtMy43MTEgMS44MzgtMS4xODctLjAwNi0yLjIzOS0uNDQtMy4xNTctMS4zMDJhLjEwNy4xMDcgMCAwMC0uMTA1LS4wMjRjLS4zODguMTI1LS43OC4xNDMtMS4yMDQuMTM4YTQuNDQxIDQuNDQxIDAgMDEtMS45NDUtLjQ2NiA0LjU0NCA0LjU0NCAwIDAxLTEuNjEtMS4zMzVjLS4xNTItLjIwMi0uMzAzLS4zOTItLjQxNC0uNjE3YTUuODEgNS44MSAwIDAxLS4zNy0uOTYxIDQuNTgyIDQuNTgyIDAgMDEtLjAxNC0yLjI5OC4xMjQuMTI0IDAgMDAuMDA2LS4wNTYuMDg1LjA4NSAwIDAwLS4wMjctLjA0OCA0LjQ2NyA0LjQ2NyAwIDAxLTEuMDM0LTEuNjUxIDMuODk2IDMuODk2IDAgMDEtLjI1MS0xLjE5MiA1LjE4OSA1LjE4OSAwIDAxLjE0MS0xLjZjLjMzNy0xLjExMi45ODItMS45ODUgMS45MzMtMi42MTguMjEyLS4xNDEuNDEzLS4yNTEuNjAxLS4zMy4yMTUtLjA4OS40My0uMTY0LjY0Ni0uMjI3YS4wOTguMDk4IDAgMDAuMDY1LS4wNjYgNC41MSA0LjUxIDAgMDEuODI5LTEuNjE1IDQuNTM1IDQuNTM1IDAgMDExLjgzNy0xLjM4OHptMy40ODIgMTAuNTY1YS42MzcuNjM3IDAgMDAwIDEuMjcyaDMuNjM2YS42MzcuNjM3IDAgMTAwLTEuMjcyaC0zLjYzNnpNOC40NjIgOS4yM2EuNjM3LjYzNyAwIDAwLTEuMTA2LjYzMWwxLjI3MiAyLjIyNC0xLjI2NiAyLjEzNmEuNjM2LjYzNiAwIDEwMS4wOTUuNjQ5bDEuNDU0LTIuNDU1YS42MzYuNjM2IDAgMDAuMDA1LS42NEw4LjQ2MiA5LjIzeiIgZmlsbD0idXJsKCNsb2JlLWljb25zLWNvZGV4LV9SXzBfKSI+PC9wYXRoPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaWQ9ImxvYmUtaWNvbnMtY29kZXgtX1JfMF8iIHgxPSIxMiIgeDI9IjEyIiB5MT0iMyIgeTI9IjIxIj48c3RvcCBzdG9wLWNvbG9yPSIjQjFBN0ZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIuNSIgc3RvcC1jb2xvcj0iIzdBOURGRiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzM5NDFGRiI+PC9zdG9wPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjwvc3ZnPg==”
- “Antigravity”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkFudGlncmF2aXR5PC90aXRsZT48bWFzayBoZWlnaHQ9IjIzIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0wLV9SXzBfIiBtYXNrVW5pdHM9InVzZXJTcGFjZU9uVXNlIiB3aWR0aD0iMjQiIHg9IjAiIHk9IjEiPjxwYXRoIGQ9Ik0yMS43NTEgMjIuNjA3YzEuMzQgMS4wMDUgMy4zNS4zMzUgMS41MDgtMS41MDhDMTcuNzMgMTUuNzQgMTguOTA0IDEgMTIuMDM3IDEgNS4xNyAxIDYuMzQyIDE1Ljc0LjgxNSAyMS4xYy0yLjAxIDIuMDA5LjE2NyAyLjUxMSAxLjUwNyAxLjUwNiA1LjE5Mi0zLjUxNyA0Ljg1Ny05LjcxNCA5LjcxNS05LjcxNCA0Ljg1NyAwIDQuNTIyIDYuMTk3IDkuNzE0IDkuNzE1eiIgZmlsbD0iI2ZmZiI+PC9wYXRoPjwvbWFzaz48ZyBtYXNrPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktMC1fUl8wXykiPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTEtX1JfMF8pIj48cGF0aCBkPSJNLTEuMDE4LTMuOTkyYy0uNDA4IDMuNTkxIDIuNjg2IDYuODkgNi45MSA3LjM3IDQuMjI1LjQ4IDcuOTgtMi4wNDMgOC4zODctNS42MzMuNDA4LTMuNTktMi42ODYtNi44OS02LjkxLTcuMzctNC4yMjUtLjQ3OS03Ljk4IDIuMDQzLTguMzg3IDUuNjMzeiIgZmlsbD0iI0ZGRTQzMiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0yLV9SXzBfKSI+PHBhdGggZD0iTTE1LjI2OSA3Ljc0N2MxLjA1OCA0LjU1NyA1LjY5MSA3LjM3NCAxMC4zNDggNi4yOTMgNC42NTctMS4wODIgNy41NzUtNS42NTMgNi41MTYtMTAuMjEtMS4wNTgtNC41NTYtNS42OTEtNy4zNzQtMTAuMzQ4LTYuMjkyLTQuNjU3IDEuMDgyLTcuNTc1IDUuNjUzLTYuNTE2IDEwLjIxeiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0zLV9SXzBfKSI+PHBhdGggZD0iTS0xMi40NDMgMTAuODA0YzEuMzM4IDQuNzAzIDcuMzYgNy4xMSAxMy40NTMgNS4zNzggNi4wOTItMS43MzMgOS45NDctNi45NSA4LjYxLTExLjY1MkM4LjI4Mi0uMTczIDIuMjYtMi41OC0zLjgzMy0uODQ4LTkuOTI1Ljg4NC0xMy43OCA2LjEtMTIuNDQzIDEwLjgwNHoiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNC1fUl8wXykiPjxwYXRoIGQ9Ik0tMTIuNDQzIDEwLjgwNGMxLjMzOCA0LjcwMyA3LjM2IDcuMTEgMTMuNDUzIDUuMzc4IDYuMDkyLTEuNzMzIDkuOTQ3LTYuOTUgOC42MS0xMS42NTJDOC4yODItLjE3MyAyLjI2LTIuNTgtMy44MzMtLjg0OC05LjkyNS44ODQtMTMuNzggNi4xLTEyLjQ0MyAxMC44MDR6IiBmaWxsPSIjMDBCOTVDIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTUtX1JfMF8pIj48cGF0aCBkPSJNLTcuNjA4IDE0LjcwM2MzLjM1MiAzLjQyNCA5LjEyNiAzLjIwOCAxMi44OTYtLjQ4MyAzLjc3LTMuNjkgNC4xMDgtOS40NTkuNzU2LTEyLjg4M0MyLjY5LTIuMDg3LTMuMDgzLTEuODcxLTYuODUzIDEuODJjLTMuNzcgMy42OS00LjEwOCA5LjQ1OC0uNzU1IDEyLjg4M3oiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNi1fUl8wXykiPjxwYXRoIGQ9Ik05LjkzMiAyNy42MTdjMS4wNCA0LjQ4MiA1LjM4NCA3LjMwMyA5LjcgNi4zIDQuMzE2LTEuMDAyIDYuOTcxLTUuNDQ4IDUuOTMtOS45My0xLjA0LTQuNDgzLTUuMzg0LTcuMzA0LTkuNy02LjMwMS00LjMxNiAxLjAwMi02Ljk3MSA1LjQ0OC01LjkzIDkuOTN6IiBmaWxsPSIjMzE4NkZGIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTctX1JfMF8pIj48cGF0aCBkPSJNMi41NzItOC4xODVDLjM5Mi0zLjMyOSAyLjc3OCAyLjQ3MiA3LjkgNC43NzFjNS4xMjIgMi4zIDExLjA0Mi4yMjcgMTMuMjIyLTQuNjMgMi4xOC00Ljg1NS0uMjA1LTEwLjY1Ni01LjMyNy0xMi45NTUtNS4xMjItMi4zLTExLjA0Mi0uMjI3LTEzLjIyMiA0LjYzeiIgZmlsbD0iI0ZCQkMwNCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS04LV9SXzBfKSI+PHBhdGggZD0iTS0zLjI2NyAzOC42ODZjLTUuMjc3LTIuMDcyIDMuNzQyLTE5LjExNyA1Ljk4NC0yNC44MyAyLjI0My01LjcxMiA4LjM0LTguNjY0IDEzLjYxNi02LjU5MiA1LjI3OCAyLjA3MSAxMS41MzMgMTMuNDgyIDkuMjkgMTkuMTk1LTIuMjQyIDUuNzEzLTIzLjYxMyAxNC4yOTgtMjguODkgMTIuMjI3eiIgZmlsbD0iIzMxODZGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS05LV9SXzBfKSI+PHBhdGggZD0iTTI4LjcxIDE3LjQ3MWMtMS40MTMgMS42NDktNS4xLjgwOC04LjIzNi0xLjg3OC0zLjEzNS0yLjY4Ny00LjUzMS02LjIwMS0zLjExOC03Ljg1IDEuNDEyLTEuNjQ5IDUuMS0uODA4IDguMjM1IDEuODc4czQuNTMyIDYuMiAzLjExOSA3Ljg1eiIgZmlsbD0iIzc0OUJGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXykiPjxwYXRoIGQ9Ik0xOC4xNjMgOS4wNzdjNS44MSAzLjkzIDEyLjUwMiA0LjE5IDE0Ljk0Ni41NzcgMi40NDMtMy42MTItLjI4Ny05LjcyNy02LjA5OC0xMy42NTgtNS44MS0zLjkzMS0xMi41MDItNC4xOS0xNC45NDYtLjU3Ny0yLjQ0MyAzLjYxMi4yODcgOS43MjcgNi4wOTggMTMuNjU4eiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXykiPjxwYXRoIGQ9Ik0tLjkxNSAyLjY4NGMtMS40NCAzLjQ3My0uOTcgNi45NjcgMS4wNSA3LjgwNCAyLjAyLjgzNyA0LjgyNC0xLjMgNi4yNjQtNC43NzIgMS40NC0zLjQ3My45Ny02Ljk2Ny0xLjA1LTcuODA0LTIuMDItLjgzNy00LjgyNCAxLjMtNi4yNjQgNC43NzJ6IiBmaWxsPSIjRkZFRTQ4Ij48L3BhdGg+PC9nPjwvZz48ZGVmcz48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjE3LjU4NyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMS1fUl8wXyIgd2lkdGg9IjE5LjgzOCIgeD0iLTMuMjg4IiB5PSItMTEuOTE3Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIxLjExNyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM4LjU2NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMi1fUl8wXyIgd2lkdGg9IjM4LjkiIHg9IjQuMjUxIiB5PSItMTMuNDkzIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI1LjQiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNi41MTciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTMtX1JfMF8iIHdpZHRoPSI0MC45NTUiIHg9Ii0yMS44ODkiIHk9Ii0xMC41OTIiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjQuNTkxIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzYuNTE3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS00LV9SXzBfIiB3aWR0aD0iNDAuOTU1IiB4PSItMjEuODg5IiB5PSItMTAuNTkyIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjU5MSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM2LjU5NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNS1fUl8wXyIgd2lkdGg9IjM2LjYzMiIgeD0iLTE5LjA5OSIgeT0iLTEwLjI3OCI+PGZlRmxvb2QgZmxvb2Qtb3BhY2l0eT0iMCIgcmVzdWx0PSJCYWNrZ3JvdW5kSW1hZ2VGaXgiPjwvZmVGbG9vZD48ZmVCbGVuZCBpbj0iU291cmNlR3JhcGhpYyIgaW4yPSJCYWNrZ3JvdW5kSW1hZ2VGaXgiIHJlc3VsdD0ic2hhcGUiPjwvZmVCbGVuZD48ZmVHYXVzc2lhbkJsdXIgcmVzdWx0PSJlZmZlY3QxX2ZvcmVncm91bmRCbHVyXzk3N18xMTUiIHN0ZERldmlhdGlvbj0iNC41OTEiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNC4wODciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTYtX1JfMF8iIHdpZHRoPSIzMy41MzMiIHg9Ii45ODEiIHk9IjguNzU4Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjM2MyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM1LjI3NiIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNy1fUl8wXyIgd2lkdGg9IjM1Ljk3OCIgeD0iLTYuMTQzIiB5PSItMjEuNjU5Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjk1NCI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjQ2LjUyMyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOC1fUl8wXyIgd2lkdGg9IjQ1LjExNCIgeD0iLTExLjk2IiB5PSItLjQ2Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjUzMSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjI0LjA1NCIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOS1fUl8wXyIgd2lkdGg9IjI1LjA5NCIgeD0iMTAuNDg1IiB5PSIuNTgiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMTU5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzAuMDA3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXyIgd2lkdGg9IjMzLjUwOCIgeD0iNS44MzMiIHk9Ii0xMi40NjciPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjIuNjY5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMjYuMTUxIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXyIgd2lkdGg9IjIyLjE5NCIgeD0iLTguMzU1IiB5PSItOC44NzYiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMzAzIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjwvZGVmcz48L3N2Zz4=”
- “Shell”
- “SIGO-22 is merged into feat/sigo-13 as”
- “pnpm check”
- “lint ✓ types ✓ boundaries ✓”
- “tests 412 passed · 0 failed”
- “Read docs/agents/acceptance.md”
- “Sub-tickets”
- “SIGO-19 mobile forms done”
- “SIGO-20 mobile overlays done”
- “SIGO-21 mobile display done”
- “SIGO-22 completeness done”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “Mark the Android items as unverified and move on to done?”
- “❯ 1 Mark as unverified”
- “git:(feat/sigo-13) git diff --shortstat”
- “git:(feat/sigo-13) git log --oneline -3”
- “Merge SIGO-22”
- “feat(ui): mobile overlays”
- “Merge SIGO-19 mobile forms”
- “git:(feat/sigo-13)”
- “VITE”
- “v7.1.3 ready in 412 ms”
- “➜ Local: http://127.0.0.1:5173/”
- “➜ Network: use --host to expose”
- “hmr update”
- “SIGO-13 wrap-up”
- “claude · sigo-13 · feat/sigo-13”
- “zsh · sigo-13”
- “pnpm dev:web”
- “Computer slowdown check”
- “Audit terminal shortcuts”
- “MacBook Pro is offline”
- “This is how it looked 12 minutes ago. You can read it, and type again when it is back.”
- “Explainers”
- “Workspaces”
- “Projects”
- “Make the sidebar remember which folders are open”
- “Move the workspace sync contract to version 3 and migrate old data”
- “Iris”
- “Instant payouts”
- “M13 3L6 13.500h6L10.500 21 18 10.500h-6z”
- “Metrics API”
- “Move all card payments to the new ledger before January ends”
- “M4 6.5h16v11H4zM4 10.5h16”
- “Payments”
- “PR acceptance”
- “Review MR 769”
- “First customers”
- “M6 21V4M6 5h12l-3 4 3 4H6”
- “Side project”
- “Sentry on-call”
- “Checkout error 8F21”
- “Check GitHub Runner”
- “Add an index to the orders table”
- “Lent to”
- “Hide helpers”
- “Show helpers”
- “tree-add tree-add-on”
- “MacBook Pro”
- “Offline for 12 minutes”
- “Mac mini”
- “Write the release notes for 0.42”
- “Fix the flaky relay reconnect test”
- “整理设计评审里的待办事项”
- “Move the pairing page to the new dialog”
- “Update dependencies”
- “Check what is not pushed yet”
- “Explain the layout machine”
- “Trim the desktop bundle”
- “Reading powermetrics needs sudo.”
- “Run e2e regression”
- “e2e shard 2”
- “Compare API docs”
- “Files”
- “M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2zM14 2v5a1 1 0 0 0 1 1h5”
- “Changes”
- “M15 6a9 9 0 0 0-9 9V3M18 3a3 3 0 1 0 0 6a3 3 0 1 0 0-6M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6”
- “Terminal”
- “⌘T”
- “Start an agent”
- “OpenCode”
- “M16 6H8v12h8V6zm4 16H4V2h16v20z”
- “Pi (Not installed)”
- “M2.610 2.610H16.690V12H12V16.690H7.310V21.390H2.610ZM7.310 7.310V12H12V7.310ZM16.690 12H21.390V21.390H16.690Z”
- “New terminal…”
- “New scratch terminal”
- “(Running)”
- “⌘J”
- “New worktree…”
- “Open worktree…”
- “New Space on”
- “Offline”
- “No Spaces”
- “New in training”
- “Needs an update”
- “Update Sigo on vps-tokyo”
- “Update Sigo”
- “vps-tokyo has a newer Sigo. Update Sigo on this computer”
- “New in”
- “This computer”
- “this computer”
- “Not approved”
- “Try”
- “choose it to ask”
- “offline for 3 days”
- “Paused”
- “New Bot”
- “New Bot, sign in first”
- “SIGO-19 mobile forms”
- “SIGO-20 mobile overlays”
- “SIGO-21 mobile display”
- “SIGO-22 completeness”
- “Snoozed”
- “Needs you”
- “Done”
- “Working”
- “Idle”
- “Without a tab”
- “, on”
- “Pinned”
- “Bots”
- “Agents that work on their own.”
- “Sign in to create Bots”
- “Spaces”
- “The folders you work in.”
- “New Space or computer”
- “All computers”
- “on other computers”
- “Inbox unavailable”
- “Agents”
- “They show again when a computer is online.”
- “Whoever works in your Spaces.”
- “Group by: Space”
- “Group by: State”
- “Add phone…”
- “Account”
- “Sign out”
- “M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9”
- “Mark as unread”
- “Cancel reminder”
- “Remind in 1 hour”
- “Unpin”
- “Pin”
- “Mute (push only)”
- “thing needs you”
- “things need you”
- “A device waits for you”
- “This computer needs attention”
- “Left”
- “Top”
- “, smallest size”
- “M4 5v14M20 12H9M14 7l-5 5 5 5”
- “M5 4h14M12 20V9M7 14l5-5 5 5”
- “M19 12H5M11 6l-6 6 6 6”
- “M12 19V5M6 11l6-6 6 6”
- “M20 5v14M4 12h11M10 7l5 5-5 5”
- “M5 20h14M12 4v11M7 10l5 5 5-5”
- “M5 12h14M13 6l6 6-6 6”
- “M12 5v14M6 13l6 6 6-6”
- “Close”
- “Close ⌘W”
- “more tabs”
- “minmax(0, 1.4fr) minmax(0, 1fr)”
- “minmax(0, 1fr)”
- “minmax(0, 1fr) minmax(0, 1fr)”
- “Show sidebar”
- “Hide sidebar”
