<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Account and devices (DeskDevices)

- Source: [DeskDevices.dc.html](../DeskDevices.dc.html)
- Source hash: `sha256:cc715e18fe1fd39e`
- Page title: Sigo · Account and devices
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
| `requireApproval` | boolean | true / false | false |
| `removal` | enum | none / confirm / removing / failed / linkChanged / pending / revokeDevice | "none" |
| `link` | enum | linked / environmentTaken / keyChanged | "linked" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, requireApproval=true | desktop | partial | 1 |
| platform=desktop, requireApproval=false | desktop | partial | 1 |
| platform=web, requireApproval=true | web | implemented | 1 |
| platform=web, requireApproval=false | web | implemented | 1 |
| platform=desktop, account=signedOut / signingIn / failed / cliLinked | desktop | partial | 2 |
| platform=desktop, removal=none / confirm / removing / failed / linkChanged / pending | desktop | partial | 0 |
| platform=desktop, link=linked / environmentTaken / keyChanged | desktop | partial | 0 |
| platform=desktop, account=signedOut / signedIn, selfHost=true / false | desktop | partial | 0 |
| platform=desktop, removal=revokeDevice | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskDevices` into `docs/design/export/DeskDevices/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, requireApproval=true | dark | `DeskDevices/platform-desktop__requireApproval-true.dark.png` |
| platform=desktop, requireApproval=true | light | `DeskDevices/platform-desktop__requireApproval-true.light.png` |
| platform=desktop, requireApproval=false | dark | `DeskDevices/platform-desktop__requireApproval-false.dark.png` |
| platform=desktop, requireApproval=false | light | `DeskDevices/platform-desktop__requireApproval-false.light.png` |
| platform=web, requireApproval=true | dark | `DeskDevices/platform-web__requireApproval-true.dark.png` |
| platform=web, requireApproval=true | light | `DeskDevices/platform-web__requireApproval-true.light.png` |
| platform=web, requireApproval=false | dark | `DeskDevices/platform-web__requireApproval-false.dark.png` |
| platform=web, requireApproval=false | light | `DeskDevices/platform-web__requireApproval-false.light.png` |
| platform=desktop, account=signedOut | dark | `DeskDevices/platform-desktop__account-signedOut.dark.png` |
| platform=desktop, account=signedOut | light | `DeskDevices/platform-desktop__account-signedOut.light.png` |
| platform=desktop, account=signingIn | dark | `DeskDevices/platform-desktop__account-signingIn.dark.png` |
| platform=desktop, account=signingIn | light | `DeskDevices/platform-desktop__account-signingIn.light.png` |
| platform=desktop, account=failed | dark | `DeskDevices/platform-desktop__account-failed.dark.png` |
| platform=desktop, account=failed | light | `DeskDevices/platform-desktop__account-failed.light.png` |
| platform=desktop, account=cliLinked | dark | `DeskDevices/platform-desktop__account-cliLinked.dark.png` |
| platform=desktop, account=cliLinked | light | `DeskDevices/platform-desktop__account-cliLinked.light.png` |
| platform=desktop, removal=none | dark | `DeskDevices/platform-desktop__removal-none.dark.png` |
| platform=desktop, removal=none | light | `DeskDevices/platform-desktop__removal-none.light.png` |
| platform=desktop, removal=confirm | dark | `DeskDevices/platform-desktop__removal-confirm.dark.png` |
| platform=desktop, removal=confirm | light | `DeskDevices/platform-desktop__removal-confirm.light.png` |
| platform=desktop, removal=removing | dark | `DeskDevices/platform-desktop__removal-removing.dark.png` |
| platform=desktop, removal=removing | light | `DeskDevices/platform-desktop__removal-removing.light.png` |
| platform=desktop, removal=failed | dark | `DeskDevices/platform-desktop__removal-failed.dark.png` |
| platform=desktop, removal=failed | light | `DeskDevices/platform-desktop__removal-failed.light.png` |
| platform=desktop, removal=linkChanged | dark | `DeskDevices/platform-desktop__removal-linkChanged.dark.png` |
| platform=desktop, removal=linkChanged | light | `DeskDevices/platform-desktop__removal-linkChanged.light.png` |
| platform=desktop, removal=pending | dark | `DeskDevices/platform-desktop__removal-pending.dark.png` |
| platform=desktop, removal=pending | light | `DeskDevices/platform-desktop__removal-pending.light.png` |
| platform=desktop, link=linked | dark | `DeskDevices/platform-desktop__link-linked.dark.png` |
| platform=desktop, link=linked | light | `DeskDevices/platform-desktop__link-linked.light.png` |
| platform=desktop, link=environmentTaken | dark | `DeskDevices/platform-desktop__link-environmentTaken.dark.png` |
| platform=desktop, link=environmentTaken | light | `DeskDevices/platform-desktop__link-environmentTaken.light.png` |
| platform=desktop, link=keyChanged | dark | `DeskDevices/platform-desktop__link-keyChanged.dark.png` |
| platform=desktop, link=keyChanged | light | `DeskDevices/platform-desktop__link-keyChanged.light.png` |
| platform=desktop, account=signedOut, selfHost=true | dark | `DeskDevices/platform-desktop__account-signedOut__selfHost-true.dark.png` |
| platform=desktop, account=signedOut, selfHost=true | light | `DeskDevices/platform-desktop__account-signedOut__selfHost-true.light.png` |
| platform=desktop, account=signedOut, selfHost=false | dark | `DeskDevices/platform-desktop__account-signedOut__selfHost-false.dark.png` |
| platform=desktop, account=signedOut, selfHost=false | light | `DeskDevices/platform-desktop__account-signedOut__selfHost-false.light.png` |
| platform=desktop, account=signedIn, selfHost=true | dark | `DeskDevices/platform-desktop__account-signedIn__selfHost-true.dark.png` |
| platform=desktop, account=signedIn, selfHost=true | light | `DeskDevices/platform-desktop__account-signedIn__selfHost-true.light.png` |
| platform=desktop, account=signedIn, selfHost=false | dark | `DeskDevices/platform-desktop__account-signedIn__selfHost-false.dark.png` |
| platform=desktop, account=signedIn, selfHost=false | light | `DeskDevices/platform-desktop__account-signedIn__selfHost-false.light.png` |
| platform=desktop, removal=revokeDevice | dark | `DeskDevices/platform-desktop__removal-revokeDevice.dark.png` |
| platform=desktop, removal=revokeDevice | light | `DeskDevices/platform-desktop__removal-revokeDevice.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, bots={{shellBots}})
- **DeskSettingsNav** (theme={{theme}}, page=account, signed-in={{signedIn}}, platform={{platform}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{isWeb}}`
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}`
      - h2 “Settings”
    - component **DeskSettingsNav**
  - header
    - h1 “Account and devices”
    - if `{{isWeb}}`
      - button aria-label=“Close settings” type=“button”
        - svg
  - main
    - if `{{signedIn}}`
      - section
        - h2 “Account”
        - “Z”
        - “zio-314”
        - “GitHub · official server · end-to-end encrypted”
        - button type=“button” “Sign out”
      - if `{{showLinkAlert}}`
        - div role=“alert”
          - svg
          - “{{linkAlert}}”
    - if `{{signedOut}}`
      - section aria-label=“Not signed in”
        - svg
        - h2 “Not signed in”
      - section
        - h2 “Account”
        - “{{stateTitle}}”
        - “{{stateBody}}”
        - if `{{cliLinked}}`
          - “Already linked to zio-314 with”
          - code “sigo computer link”
          - “. Sign in to manage it here”
        - if `{{showSignIn}}`
          - button type=“button” “{{signInLabel}}”
        - if `{{signingIn}}`
          - button type=“button” “Cancel”
          - button type=“button” “Open browser again”
        - “Server”
        - “Official · Sigo runs your account and relay”
        - if `{{showSelfHostLink}}`
          - button type=“button” “Use self-hosted server”
        - if `{{selfHost}}`
          - label
            - “Server address”
            - “https://sigo.example.com”
            - “Starts with https:// and has no path”
          - button type=“button” “Use the official server”
          - button type=“button” “Continue”
    - if `{{signedIn}}`
      - section
        - h2 “Devices that can access this computer”
        - a → DeskAddPhone
          - svg
          - “Add phone…”
        - if `{{showNewBanner}}`
          - div role=“status”
            - svg
            - “Pixel 8 just connected through your account”
            - “If it wasn't you, revoke it now. It loses access right away”
            - button type=“button” “That's me”
            - button type=“button” “Not me, revoke”
        - if `{{showRequest}}`
          - div role=“status”
            - svg
            - “Pixel 8 requests access”
            - “Check the code on the phone:”
            - “K7QM-2XFD”
            - “· expires in 9 min”
            - button type=“button” “Deny”
            - button type=“button” “Approve”
        - each `{{devices}}` as `d`
          - if `{{d.isPhone}}`
            - svg
          - if `{{d.isBrowser}}`
            - svg
          - “{{d.name}}”
          - “{{d.line}}”
          - button aria-label=“Revoke {{d.name}}” type=“button” “Revoke…”
        - label “Ask before a new device connects”
        - “{{approvalSub}}”
        - button role=“switch” aria-checked=“{{approvalOn}}” type=“button”
      - section
        - h2 “My computers”
        - “{{machineCount}} of 3 · phones and browsers don't use a slot”
        - each `{{machines}}` as `m`
          - svg
          - “{{m.name}}”
          - if `{{m.isSelf}}` “This computer”
          - “{{m.line}}”
          - if `{{m.canRemove}}`
            - button aria-label=“Remove {{m.name}}” type=“button” “Remove…”
        - p
          - “Add a computer by signing in on it. Without a screen, run”
          - code “sigo computer link --device-code”
  - if `{{revokingDevice}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Revoke iPhone 17 Pro?”
      - p “It disconnects now and can't open this computer again unless you restore it under Revoked.”
      - button type=“button” “Cancel”
      - button type=“button” “Revoke device”
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove home-mini?”
      - p “It leaves My computers and frees a slot. To add it back, sign in on that computer again.”
      - if `{{removeError}}`
        - p role=“alert”
          - svg
          - “{{removeError}}”
      - button type=“button” “Cancel”
      - button type=“button” “{{removeLabel}}”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Account and devices”
- “Close settings”
- “Account”
- “Z”
- “zio-314”
- “GitHub · official server · end-to-end encrypted”
- “Sign out”
- “Not signed in”
- “Already linked to zio-314 with”
- “sigo computer link”
- “. Sign in to manage it here”
- “Cancel”
- “Open browser again”
- “Server”
- “Official · Sigo runs your account and relay”
- “Use self-hosted server”
- “Server address”
- “https://sigo.example.com”
- “Starts with https:// and has no path”
- “Use the official server”
- “Continue”
- “Devices that can access this computer”
- “Add phone…”
- “Pixel 8 just connected through your account”
- “If it wasn't you, revoke it now. It loses access right away”
- “That's me”
- “Not me, revoke”
- “Pixel 8 requests access”
- “Check the code on the phone:”
- “K7QM-2XFD”
- “· expires in 9 min”
- “Deny”
- “Approve”
- “Revoke {{d.name}}”
- “Revoke…”
- “Ask before a new device connects”
- “My computers”
- “{{machineCount}} of 3 · phones and browsers don't use a slot”
- “This computer”
- “Remove {{m.name}}”
- “Remove…”
- “Add a computer by signing in on it. Without a screen, run”
- “sigo computer link --device-code”
- “Revoke iPhone 17 Pro?”
- “It disconnects now and can't open this computer again unless you restore it under Revoked.”
- “Revoke device”
- “Remove home-mini?”
- “It leaves My computers and frees a slot. To add it back, sign in on that computer again.”

### Script (default data and state-switched copy)

- “MacBook Pro”
- “Linked Nov 2”
- “Offline · linked Nov 2”
- “Offline”
- “Online · 14 terminals”
- “Online”
- “CLI sign-in · 1 core · 3 terminals”
- “Online · 3 terminals”
- “Last online Nov 21”
- “Offline for 3 days”
- “This computer is linked to ada-lab. Sign in as ada-lab, or remove it from that account’s My computers, then sign in again.”
- “Your account still has an old record of this computer. Remove it from My computers below, and this computer links again.”
- “Couldn't remove the computer. Check your network, then try again.”
- “home-mini signed in again since this list loaded. Close this, check My computers, then try again.”
- “Sigo is still disconnecting home-mini. Try again in a moment.”
- “iPhone 17 Pro”
- “QR code added · Nov 2”
- “Observing dev:web”
- “Observing dev:web · added with a QR code Nov 2”
- “Pixel 8”
- “Account sign-in · just now”
- “Online · signed in just now”
- “Chrome · work computer”
- “Account sign-in · Oct 28”
- “Last seen 3 days ago · signed in Oct 28”
- “Get started”
- “Finish signing in in your browser”
- “Sign-in didn't finish”
- “Use Bots and reach your computers from any device. Terminals here work without an account”
- “Sigo opened your browser. Come back here when you're done”
- “The browser didn't return to Sigo. Check your connection, then try again”
- “Try again”
- “Sign in”
- “Removing…”
- “Remove computer”
- “A new device shows a code. It connects after you approve it here”
- “Off: any device signed in to your account connects right away”
