<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace settings · Lark (DeskLarkSetup)

- Source: [DeskLarkSetup.dc.html](../DeskLarkSetup.dc.html)
- Source hash: `sha256:f3e99b0e7ee6569b`
- Page title: Desktop · Workspace settings · Lark
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | empty / copied / filling / checking / badId / badSecret / callback / disabled / unpublished / waiting / cancelled / expired / failed / offline / company / approval / connected / joiningOff / replace / rejected / saved / selfHosted / linkCopied / noLink | "empty" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=empty / copied / filling / checking / badId / badSecret / callback / disabled / unpublished / waiting / cancelled / expired / failed / offline / company / approval / connected / joiningOff / replace / rejected / saved / selfHosted | desktop | partial | 1 |
| platform=desktop, state=linkCopied / noLink | desktop | partial | 1 |
| platform=web, state=empty / copied / filling / checking / badId / badSecret / callback / disabled / unpublished / waiting / cancelled / expired / failed / offline / company / approval / connected / joiningOff / replace / rejected / saved / selfHosted | web | partial | 3 |
| platform=web, state=linkCopied / noLink | web | partial | 1 |

State screenshots (run `pnpm design:render DeskLarkSetup` into `docs/design/export/DeskLarkSetup/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=empty | dark | `DeskLarkSetup/platform-desktop__state-empty.dark.png` |
| platform=desktop, state=empty | light | `DeskLarkSetup/platform-desktop__state-empty.light.png` |
| platform=desktop, state=copied | dark | `DeskLarkSetup/platform-desktop__state-copied.dark.png` |
| platform=desktop, state=copied | light | `DeskLarkSetup/platform-desktop__state-copied.light.png` |
| platform=desktop, state=filling | dark | `DeskLarkSetup/platform-desktop__state-filling.dark.png` |
| platform=desktop, state=filling | light | `DeskLarkSetup/platform-desktop__state-filling.light.png` |
| platform=desktop, state=checking | dark | `DeskLarkSetup/platform-desktop__state-checking.dark.png` |
| platform=desktop, state=checking | light | `DeskLarkSetup/platform-desktop__state-checking.light.png` |
| platform=desktop, state=badId | dark | `DeskLarkSetup/platform-desktop__state-badId.dark.png` |
| platform=desktop, state=badId | light | `DeskLarkSetup/platform-desktop__state-badId.light.png` |
| platform=desktop, state=badSecret | dark | `DeskLarkSetup/platform-desktop__state-badSecret.dark.png` |
| platform=desktop, state=badSecret | light | `DeskLarkSetup/platform-desktop__state-badSecret.light.png` |
| platform=desktop, state=callback | dark | `DeskLarkSetup/platform-desktop__state-callback.dark.png` |
| platform=desktop, state=callback | light | `DeskLarkSetup/platform-desktop__state-callback.light.png` |
| platform=desktop, state=disabled | dark | `DeskLarkSetup/platform-desktop__state-disabled.dark.png` |
| platform=desktop, state=disabled | light | `DeskLarkSetup/platform-desktop__state-disabled.light.png` |
| platform=desktop, state=unpublished | dark | `DeskLarkSetup/platform-desktop__state-unpublished.dark.png` |
| platform=desktop, state=unpublished | light | `DeskLarkSetup/platform-desktop__state-unpublished.light.png` |
| platform=desktop, state=waiting | dark | `DeskLarkSetup/platform-desktop__state-waiting.dark.png` |
| platform=desktop, state=waiting | light | `DeskLarkSetup/platform-desktop__state-waiting.light.png` |
| platform=desktop, state=cancelled | dark | `DeskLarkSetup/platform-desktop__state-cancelled.dark.png` |
| platform=desktop, state=cancelled | light | `DeskLarkSetup/platform-desktop__state-cancelled.light.png` |
| platform=desktop, state=expired | dark | `DeskLarkSetup/platform-desktop__state-expired.dark.png` |
| platform=desktop, state=expired | light | `DeskLarkSetup/platform-desktop__state-expired.light.png` |
| platform=desktop, state=failed | dark | `DeskLarkSetup/platform-desktop__state-failed.dark.png` |
| platform=desktop, state=failed | light | `DeskLarkSetup/platform-desktop__state-failed.light.png` |
| platform=desktop, state=offline | dark | `DeskLarkSetup/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskLarkSetup/platform-desktop__state-offline.light.png` |
| platform=desktop, state=company | dark | `DeskLarkSetup/platform-desktop__state-company.dark.png` |
| platform=desktop, state=company | light | `DeskLarkSetup/platform-desktop__state-company.light.png` |
| platform=desktop, state=approval | dark | `DeskLarkSetup/platform-desktop__state-approval.dark.png` |
| platform=desktop, state=approval | light | `DeskLarkSetup/platform-desktop__state-approval.light.png` |
| platform=desktop, state=connected | dark | `DeskLarkSetup/platform-desktop__state-connected.dark.png` |
| platform=desktop, state=connected | light | `DeskLarkSetup/platform-desktop__state-connected.light.png` |
| platform=desktop, state=joiningOff | dark | `DeskLarkSetup/platform-desktop__state-joiningOff.dark.png` |
| platform=desktop, state=joiningOff | light | `DeskLarkSetup/platform-desktop__state-joiningOff.light.png` |
| platform=desktop, state=replace | dark | `DeskLarkSetup/platform-desktop__state-replace.dark.png` |
| platform=desktop, state=replace | light | `DeskLarkSetup/platform-desktop__state-replace.light.png` |
| platform=desktop, state=rejected | dark | `DeskLarkSetup/platform-desktop__state-rejected.dark.png` |
| platform=desktop, state=rejected | light | `DeskLarkSetup/platform-desktop__state-rejected.light.png` |
| platform=desktop, state=saved | dark | `DeskLarkSetup/platform-desktop__state-saved.dark.png` |
| platform=desktop, state=saved | light | `DeskLarkSetup/platform-desktop__state-saved.light.png` |
| platform=desktop, state=selfHosted | dark | `DeskLarkSetup/platform-desktop__state-selfHosted.dark.png` |
| platform=desktop, state=selfHosted | light | `DeskLarkSetup/platform-desktop__state-selfHosted.light.png` |
| platform=desktop, state=linkCopied | dark | `DeskLarkSetup/platform-desktop__state-linkCopied.dark.png` |
| platform=desktop, state=linkCopied | light | `DeskLarkSetup/platform-desktop__state-linkCopied.light.png` |
| platform=desktop, state=noLink | dark | `DeskLarkSetup/platform-desktop__state-noLink.dark.png` |
| platform=desktop, state=noLink | light | `DeskLarkSetup/platform-desktop__state-noLink.light.png` |
| platform=web, state=empty | dark | `DeskLarkSetup/platform-web__state-empty.dark.png` |
| platform=web, state=empty | light | `DeskLarkSetup/platform-web__state-empty.light.png` |
| platform=web, state=copied | dark | `DeskLarkSetup/platform-web__state-copied.dark.png` |
| platform=web, state=copied | light | `DeskLarkSetup/platform-web__state-copied.light.png` |
| platform=web, state=filling | dark | `DeskLarkSetup/platform-web__state-filling.dark.png` |
| platform=web, state=filling | light | `DeskLarkSetup/platform-web__state-filling.light.png` |
| platform=web, state=checking | dark | `DeskLarkSetup/platform-web__state-checking.dark.png` |
| platform=web, state=checking | light | `DeskLarkSetup/platform-web__state-checking.light.png` |
| platform=web, state=badId | dark | `DeskLarkSetup/platform-web__state-badId.dark.png` |
| platform=web, state=badId | light | `DeskLarkSetup/platform-web__state-badId.light.png` |
| platform=web, state=badSecret | dark | `DeskLarkSetup/platform-web__state-badSecret.dark.png` |
| platform=web, state=badSecret | light | `DeskLarkSetup/platform-web__state-badSecret.light.png` |
| platform=web, state=callback | dark | `DeskLarkSetup/platform-web__state-callback.dark.png` |
| platform=web, state=callback | light | `DeskLarkSetup/platform-web__state-callback.light.png` |
| platform=web, state=disabled | dark | `DeskLarkSetup/platform-web__state-disabled.dark.png` |
| platform=web, state=disabled | light | `DeskLarkSetup/platform-web__state-disabled.light.png` |
| platform=web, state=unpublished | dark | `DeskLarkSetup/platform-web__state-unpublished.dark.png` |
| platform=web, state=unpublished | light | `DeskLarkSetup/platform-web__state-unpublished.light.png` |
| platform=web, state=waiting | dark | `DeskLarkSetup/platform-web__state-waiting.dark.png` |
| platform=web, state=waiting | light | `DeskLarkSetup/platform-web__state-waiting.light.png` |
| platform=web, state=cancelled | dark | `DeskLarkSetup/platform-web__state-cancelled.dark.png` |
| platform=web, state=cancelled | light | `DeskLarkSetup/platform-web__state-cancelled.light.png` |
| platform=web, state=expired | dark | `DeskLarkSetup/platform-web__state-expired.dark.png` |
| platform=web, state=expired | light | `DeskLarkSetup/platform-web__state-expired.light.png` |
| platform=web, state=failed | dark | `DeskLarkSetup/platform-web__state-failed.dark.png` |
| platform=web, state=failed | light | `DeskLarkSetup/platform-web__state-failed.light.png` |
| platform=web, state=offline | dark | `DeskLarkSetup/platform-web__state-offline.dark.png` |
| platform=web, state=offline | light | `DeskLarkSetup/platform-web__state-offline.light.png` |
| platform=web, state=company | dark | `DeskLarkSetup/platform-web__state-company.dark.png` |
| platform=web, state=company | light | `DeskLarkSetup/platform-web__state-company.light.png` |
| platform=web, state=approval | dark | `DeskLarkSetup/platform-web__state-approval.dark.png` |
| platform=web, state=approval | light | `DeskLarkSetup/platform-web__state-approval.light.png` |
| platform=web, state=connected | dark | `DeskLarkSetup/platform-web__state-connected.dark.png` |
| platform=web, state=connected | light | `DeskLarkSetup/platform-web__state-connected.light.png` |
| platform=web, state=joiningOff | dark | `DeskLarkSetup/platform-web__state-joiningOff.dark.png` |
| platform=web, state=joiningOff | light | `DeskLarkSetup/platform-web__state-joiningOff.light.png` |
| platform=web, state=replace | dark | `DeskLarkSetup/platform-web__state-replace.dark.png` |
| platform=web, state=replace | light | `DeskLarkSetup/platform-web__state-replace.light.png` |
| platform=web, state=rejected | dark | `DeskLarkSetup/platform-web__state-rejected.dark.png` |
| platform=web, state=rejected | light | `DeskLarkSetup/platform-web__state-rejected.light.png` |
| platform=web, state=saved | dark | `DeskLarkSetup/platform-web__state-saved.dark.png` |
| platform=web, state=saved | light | `DeskLarkSetup/platform-web__state-saved.light.png` |
| platform=web, state=selfHosted | dark | `DeskLarkSetup/platform-web__state-selfHosted.dark.png` |
| platform=web, state=selfHosted | light | `DeskLarkSetup/platform-web__state-selfHosted.light.png` |
| platform=web, state=linkCopied | dark | `DeskLarkSetup/platform-web__state-linkCopied.dark.png` |
| platform=web, state=linkCopied | light | `DeskLarkSetup/platform-web__state-linkCopied.light.png` |
| platform=web, state=noLink | dark | `DeskLarkSetup/platform-web__state-noLink.dark.png` |
| platform=web, state=noLink | light | `DeskLarkSetup/platform-web__state-noLink.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- section role=“dialog” aria-label=“Payments settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Workspace settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}` “Workspace”
    - “P”
    - “Payments”
    - nav aria-label=“Workspace settings”
      - a → DeskWorkspaceGeneral
        - svg
        - “General”
      - a → DeskWorkspaceMembers
        - svg
        - “Members”
      - a → DeskWorkspaceStatuses
        - svg
        - “Statuses”
      - a → DeskWorkspaceLabels
        - svg
        - “Labels”
      - a aria-current=“page” → DeskLarkSetup
        - svg
        - “Lark”
  - header
    - h1 “Lark”
    - if `{{isWeb}}`
      - button aria-label=“Close Workspace settings” type=“button”
        - svg
  - main
    - if `{{connected}}`
      - section aria-label=“Lark app”
        - “Company”
        - “Acme”
        - “App ID”
        - “cli_a7d2b96c”
        - “App Secret”
        - button type=“button” “Replace App Secret…”
      - section aria-label=“Sign-in”
        - if `{{hasLink}}`
          - “Sign-in link”
          - “{{link}}”
          - button type=“button” “Change…”
          - button type=“button” “{{linkCopy}}”
          - “Lark Workplace”
          - “Paste this URL as the Web app homepage in Lark and publish a new version. Colleagues can then open Sigo from Workplace.”
          - button type=“button” “Copy homepage URL”
        - if `{{noLink}}`
          - “Sign-in link”
          - “Choose a short name for the link your colleagues will use.”
          - button type=“button” “Set up link…”
      - if `{{joiningOff}}`
        - p role=“alert” “Acme is connected, but automatic joining did not turn on. Check Lark verification below.”
      - section aria-label=“Access”
        - “Lark verification”
        - button type=“button” “Turn on verification…”
        - “Company members join automatically”
        - button role=“switch” aria-label=“Company members join automatically” aria-checked=“false” type=“button”
        - p “Leaving Acme does not end access. Remove people from Members when they leave.”
      - section aria-label=“Change app”
        - “Lark app”
        - button type=“button” “Replace Lark app…”
        - button type=“button” “Remove Lark app…”
      - if `{{saved}}`
        - p role=“status” “App Secret replaced.”
    - if `{{form}}`
      - p “Create a Lark app with no permissions, or use an existing app, even a Bot's. Sigo stores the App Secret, so it can act as that app.”
      - section aria-label=“Redirect URL”
        - “Redirect URL”
        - “{{callback}}”
        - button type=“button” “{{copy}}”
        - p “Add this URL to the app in Lark before signing in. If you see 20029, check the URL and wait a minute before trying again.”
      - label “App ID”
      - input
      - if `{{idError}}`
        - p role=“alert” “{{idError}}”
      - label “App Secret”
      - input type=“password”
      - if `{{secretError}}`
        - p role=“alert” “{{secretError}}”
      - p “Sign in as the Owner to confirm the company. Until then, nobody can use this app to sign in.”
    - if `{{waiting}}`
      - “Finish in your browser”
      - “Sign in with your company account in Lark. Come back here to confirm the company.”
      - p “The app stays off until you confirm.”
    - if `{{confirm}}`
      - “Connect Acme to Payments?”
      - “People at Acme will be able to sign in with Lark. Publish the app in Lark so your colleagues can use it.”
      - section aria-label=“Joining”
        - “Company members join automatically”
        - “{{joining}}”
        - button role=“switch” aria-label=“Company members join automatically” aria-checked=“{{autoJoin}}” type=“button”
      - p “Leaving Acme does not end access. Remove people from Members when they leave.”
    - if `{{replace}}`
      - label “New App Secret”
      - input type=“password”
      - if `{{secretError}}`
        - p role=“alert” “{{secretError}}”
      - p “The current secret stays in use until Lark accepts the new one. You cannot see it again after saving.”
    - if `{{error}}`
      - p role=“alert” “{{error}}”
    - if `{{action}}`
      - if `{{cancel}}`
        - button type=“button” “Cancel”
      - button type=“button” “{{action}}”

## Copy

### Template

- “Payments settings”
- “Window controls”
- “Close Workspace settings”
- “Minimize”
- “Zoom”
- “Workspace”
- “P”
- “Payments”
- “Workspace settings”
- “General”
- “Members”
- “Statuses”
- “Labels”
- “Lark”
- “Lark app”
- “Company”
- “Acme”
- “App ID”
- “cli_a7d2b96c”
- “App Secret”
- “Replace App Secret…”
- “Sign-in”
- “Sign-in link”
- “Change…”
- “Lark Workplace”
- “Paste this URL as the Web app homepage in Lark and publish a new version. Colleagues can then open Sigo from Workplace.”
- “Copy homepage URL”
- “Choose a short name for the link your colleagues will use.”
- “Set up link…”
- “Acme is connected, but automatic joining did not turn on. Check Lark verification below.”
- “Access”
- “Lark verification”
- “Turn on verification…”
- “Company members join automatically”
- “Leaving Acme does not end access. Remove people from Members when they leave.”
- “Change app”
- “Replace Lark app…”
- “Remove Lark app…”
- “App Secret replaced.”
- “Create a Lark app with no permissions, or use an existing app, even a Bot's. Sigo stores the App Secret, so it can act as that app.”
- “Redirect URL”
- “Add this URL to the app in Lark before signing in. If you see 20029, check the URL and wait a minute before trying again.”
- “Sign in as the Owner to confirm the company. Until then, nobody can use this app to sign in.”
- “Finish in your browser”
- “Sign in with your company account in Lark. Come back here to confirm the company.”
- “The app stays off until you confirm.”
- “Connect Acme to Payments?”
- “People at Acme will be able to sign in with Lark. Publish the app in Lark so your colleagues can use it.”
- “Joining”
- “New App Secret”
- “The current secret stays in use until Lark accepts the new one. You cannot see it again after saving.”
- “Cancel”

### Script (default data and state-switched copy)

- “Lark needs the redirect URL. Add it in Lark, wait a minute and try again.”
- “The app is off. Ask an administrator to enable it in Lark, then try again.”
- “Your colleagues cannot use this app yet. Publish it in Lark, then try again.”
- “Sign-in was cancelled. Open the browser again to confirm your company.”
- “The sign-in link expired. Start again to get a new one.”
- “Lark could not sign you in. Check that the app is enabled and try again.”
- “You are offline. Reconnect and try again.”
- “Lark could not find this app. Check the App ID in Lark.”
- “Lark rejected this App Secret. Copy the current one from Lark and try again.”
- “https://sigo.sh/lark/acme”
- “Copied”
- “Copy link”
- “Anyone at Acme can join as a Member without approval. Members already here have 7 days to verify in Lark. On a paid plan, each Member is billed.”
- “Without an invitation, Acme members send an Access request.”
- “https://sigo.example.com”
- “https://api.sigo.sh”
- “Copy URL”
- “Save App Secret”
- “Connect Acme”
- “Start again”
- “Open browser again”
- “Checking…”
- “Continue with Lark”
