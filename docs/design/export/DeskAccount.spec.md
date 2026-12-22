<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Account (DeskAccount)

- Source: [DeskAccount.dc.html](../DeskAccount.dc.html)
- Source hash: `sha256:c2ea0c0a11f191fa`
- Page title: Desktop · Account
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `account` | enum | signedIn / signedOut / signingIn / failed / cliLinked | "signedIn" |
| `selfHost` | boolean | true / false | false |
| `menu` | boolean | true / false | false |
| `notice` | enum | none / newDevice / environmentTaken / keyChanged | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, account=signedIn / signedOut / signingIn / failed / cliLinked, selfHost=false | desktop | partial | 1 |
| platform=desktop, account=signedOut / signedIn, selfHost=true | desktop | partial | 0 |
| platform=desktop, notice=none / newDevice | desktop | partial | 0 |
| platform=desktop, notice=environmentTaken / keyChanged | desktop | not-started | 0 |
| platform=desktop, menu=true / false | desktop | partial | 1 |
| platform=web, account=signedIn, notice=none | web | partial | 0 |
| platform=web, notice=newDevice | web | partial | 1 |
| platform=web, menu=true | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskAccount` into `docs/design/export/DeskAccount/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, account=signedIn, selfHost=false | dark | `DeskAccount/platform-desktop__account-signedIn__selfHost-false.dark.png` |
| platform=desktop, account=signedIn, selfHost=false | light | `DeskAccount/platform-desktop__account-signedIn__selfHost-false.light.png` |
| platform=desktop, account=signedOut, selfHost=false | dark | `DeskAccount/platform-desktop__account-signedOut__selfHost-false.dark.png` |
| platform=desktop, account=signedOut, selfHost=false | light | `DeskAccount/platform-desktop__account-signedOut__selfHost-false.light.png` |
| platform=desktop, account=signingIn, selfHost=false | dark | `DeskAccount/platform-desktop__account-signingIn__selfHost-false.dark.png` |
| platform=desktop, account=signingIn, selfHost=false | light | `DeskAccount/platform-desktop__account-signingIn__selfHost-false.light.png` |
| platform=desktop, account=failed, selfHost=false | dark | `DeskAccount/platform-desktop__account-failed__selfHost-false.dark.png` |
| platform=desktop, account=failed, selfHost=false | light | `DeskAccount/platform-desktop__account-failed__selfHost-false.light.png` |
| platform=desktop, account=cliLinked, selfHost=false | dark | `DeskAccount/platform-desktop__account-cliLinked__selfHost-false.dark.png` |
| platform=desktop, account=cliLinked, selfHost=false | light | `DeskAccount/platform-desktop__account-cliLinked__selfHost-false.light.png` |
| platform=desktop, account=signedOut, selfHost=true | dark | `DeskAccount/platform-desktop__account-signedOut__selfHost-true.dark.png` |
| platform=desktop, account=signedOut, selfHost=true | light | `DeskAccount/platform-desktop__account-signedOut__selfHost-true.light.png` |
| platform=desktop, account=signedIn, selfHost=true | dark | `DeskAccount/platform-desktop__account-signedIn__selfHost-true.dark.png` |
| platform=desktop, account=signedIn, selfHost=true | light | `DeskAccount/platform-desktop__account-signedIn__selfHost-true.light.png` |
| platform=desktop, notice=none | dark | `DeskAccount/platform-desktop__notice-none.dark.png` |
| platform=desktop, notice=none | light | `DeskAccount/platform-desktop__notice-none.light.png` |
| platform=desktop, notice=newDevice | dark | `DeskAccount/platform-desktop__notice-newDevice.dark.png` |
| platform=desktop, notice=newDevice | light | `DeskAccount/platform-desktop__notice-newDevice.light.png` |
| platform=desktop, notice=environmentTaken | dark | `DeskAccount/platform-desktop__notice-environmentTaken.dark.png` |
| platform=desktop, notice=environmentTaken | light | `DeskAccount/platform-desktop__notice-environmentTaken.light.png` |
| platform=desktop, notice=keyChanged | dark | `DeskAccount/platform-desktop__notice-keyChanged.dark.png` |
| platform=desktop, notice=keyChanged | light | `DeskAccount/platform-desktop__notice-keyChanged.light.png` |
| platform=desktop, menu=true | dark | `DeskAccount/platform-desktop__menu-true.dark.png` |
| platform=desktop, menu=true | light | `DeskAccount/platform-desktop__menu-true.light.png` |
| platform=desktop, menu=false | dark | `DeskAccount/platform-desktop__menu-false.dark.png` |
| platform=desktop, menu=false | light | `DeskAccount/platform-desktop__menu-false.light.png` |
| platform=web, account=signedIn, notice=none | dark | `DeskAccount/platform-web__account-signedIn__notice-none.dark.png` |
| platform=web, account=signedIn, notice=none | light | `DeskAccount/platform-web__account-signedIn__notice-none.light.png` |
| platform=web, notice=newDevice | dark | `DeskAccount/platform-web__notice-newDevice.dark.png` |
| platform=web, notice=newDevice | light | `DeskAccount/platform-web__notice-newDevice.light.png` |
| platform=web, menu=true | dark | `DeskAccount/platform-web__menu-true.dark.png` |
| platform=web, menu=true | light | `DeskAccount/platform-web__menu-true.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots={{shellBots}})
- **DeskSettingsNav** (theme={{theme}}, page=account, platform={{platform}}, signed-in={{signedIn}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-scrim`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}` “Settings”
    - component **DeskSettingsNav**
  - header
    - h1 “Account”
    - if `{{signedIn}}`
      - button aria-label=“More” type=“button”
        - svg
      - if `{{menu}}`
        - div role=“menu” aria-label=“More”
          - button role=“menuitem” type=“button” “Delete account…”
    - if `{{isWeb}}`
      - button aria-label=“Close Settings” type=“button”
        - svg
  - main
    - if `{{signedIn}}`
      - “Z”
      - “zio-314”
      - “{{provider}}”
      - button type=“button” “Sign out”
      - if `{{newDevice}}`
        - div role=“status”
          - “Pixel 8 just connected. Was that you?”
          - button type=“button” “Yes”
          - button type=“button” “No, revoke”
      - if `{{linkProblem}}`
        - div role=“alert”
          - “{{linkProblem}}”
          - “{{linkFix}}”
      - a → DeskPlanUsage
        - “Plan”
        - “Pro”
        - svg
      - a → DeskDevices
        - “Devices”
        - “6”
        - svg
      - a → DeskAccessTokens
        - “Personal access tokens”
        - “4”
        - svg
    - if `{{signedOut}}`
      - svg
      - “{{stateTitle}}”
      - “{{stateBody}}”
      - if `{{chooseWay}}`
        - if `{{canSignIn}}`
          - button type=“button” “{{signInLabel}}”
        - if `{{signingIn}}`
          - button type=“button” “Open the browser again”
          - button type=“button” “Cancel”
        - if `{{offerServer}}`
          - button type=“button” “Use your own server”
      - if `{{ownServer}}`
        - label “Server address”
        - input type=“url”
        - p “Starts with https:// and has no path”
        - button type=“button” “Continue”
        - button type=“button” “Use the official server”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Account”
- “More”
- “Delete account…”
- “Z”
- “zio-314”
- “Sign out”
- “Pixel 8 just connected. Was that you?”
- “Yes”
- “No, revoke”
- “Plan”
- “Pro”
- “Devices”
- “6”
- “Personal access tokens”
- “4”
- “Open the browser again”
- “Cancel”
- “Use your own server”
- “Server address”
- “Starts with https:// and has no path”
- “Continue”
- “Use the official server”

### Script (default data and state-switched copy)

- “Not signed in”
- “Sign in to use Bots and reach your computers from anywhere”
- “This computer is already linked to zio-314”
- “Finish in your browser”
- “Come back here when you're done”
- “The browser didn't come back to Sigo”
- “This computer belongs to ada-lab”
- “Sign in as ada-lab, or remove it from that account first”
- “Your account has an old record of this computer”
- “Remove it in Devices, and this computer links again”
- “GitHub · sigo.example.com”
- “GitHub”
- “Try again”
- “Sign in”
