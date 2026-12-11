<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Account and devices (DeskDevices)

- Source: [DeskDevices.dc.html](../DeskDevices.dc.html)
- Source hash: `sha256:cbffa2aeaad47a25`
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
| `removal` | enum | none / confirm / removing / failed / linkChanged / pending | "none" |
| `link` | enum | linked / environmentTaken / keyChanged | "linked" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, requireApproval=true | desktop | implemented | 0 |
| platform=desktop, requireApproval=false | desktop | implemented | 0 |
| platform=web, requireApproval=true | web | implemented | 0 |
| platform=web, requireApproval=false | web | implemented | 0 |
| platform=desktop, account=signedOut / signingIn / failed / cliLinked | desktop | implemented | 0 |
| platform=desktop, removal=none / confirm / removing / failed / linkChanged / pending | desktop | implemented | 0 |
| platform=desktop, link=linked / environmentTaken / keyChanged | desktop | implemented | 0 |
| platform=desktop, account=signedOut / signedIn, selfHost=true / false | desktop | implemented | 0 |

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

## Shared components

- **DeskShell** (theme={{theme}}, bots={{shellBots}})
- **DeskSettingsNav** (theme={{theme}}, page=account, signed-in={{signedIn}}, platform={{platform}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-attention`, `--status-attention-dim`, `--status-done`, `--surface-card`, `--surface-card-dim`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“true”
  - aside
    - h2 “Settings”
    - component **DeskSettingsNav**
  - header
    - h3 “Account and devices”
    - button aria-label=“Close settings” type=“button”
      - svg
  - main
    - if `{{signedIn}}`
      - section aria-label=“Account”
        - “Z”
        - “zio-314”
        - “GitHub sign-in · official server · end-to-end encrypted”
        - button type=“button” “Sign out”
      - if `{{showLinkAlert}}`
        - div role=“alert” “{{linkAlert}}”
    - if `{{signedOut}}`
      - section aria-label=“Not signed in”
        - svg
        - h2 “Not Signed In”
      - section
        - h2 “Account”
        - “{{stateTitle}}”
        - “{{stateBody}}”
        - if `{{cliLinked}}`
          - “This computer is already linked to zio-314 through”
          - code “sigo computer link”
          - “. Sign in to manage it here.”
        - if `{{showSignIn}}`
          - button type=“button” “{{signInLabel}}”
        - if `{{signingIn}}`
          - button type=“button” “Cancel”
          - button type=“button” “Open browser again”
        - “Server”
        - “Official · accounts and relay run on Sigo’s service”
        - if `{{showSelfHostLink}}`
          - button type=“button” “Use self-hosted server”
        - if `{{selfHost}}`
          - label
            - “Server address”
            - input aria-label=“Server address” type=“url” placeholder=“https://sigo.example.com”
          - button type=“button” “Use the official server”
          - button type=“button” “Continue”
    - if `{{signedIn}}`
      - section
        - h2 “My computers”
        - “{{machineCount}} / 3 computers · phones and browsers don’t use up a slot”
        - each `{{machines}}` as `m`
          - “{{m.name}}”
          - if `{{m.isSelf}}` “This computer”
          - “{{m.meta}}”
          - “{{m.status}}”
          - if `{{m.canRemove}}`
            - button aria-label=“Remove {{m.name}}” type=“button” “Remove”
        - p
          - “Install Sigo on another computer and sign in to the same account, and it appears here automatically. Servers without a GUI run”
          - code “sigo computer link --device-code”
          - “.”
      - section
        - h2 “Devices that can access this computer”
        - a → DeskAddPhone
          - svg
          - “Add phone”
        - if `{{showNewBanner}}`
          - div role=“status”
            - svg
            - “Pixel 8 just connected to this computer through your account.”
            - button type=“button” “That’s me”
            - button type=“button” “Not me, revoke”
        - if `{{showRequest}}`
          - div role=“status”
            - svg
            - “Pixel 8 requests access”
            - “Check the verification code on the phone”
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
          - “{{d.meta}}”
          - “{{d.activity}}”
          - button type=“button” “Revoke”
        - “New-device approval”
        - “When off, devices signed in to your account can connect directly. When on, even if your account is compromised, new devices must check a short code here before they can get in.”
        - button role=“switch” aria-label=“New-device approval” aria-checked=“{{approvalOn}}” type=“button”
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
- “Account and devices”
- “Close settings”
- “Account”
- “Z”
- “zio-314”
- “GitHub sign-in · official server · end-to-end encrypted”
- “Sign out”
- “Not signed in”
- “Not Signed In”
- “This computer is already linked to zio-314 through”
- “sigo computer link”
- “. Sign in to manage it here.”
- “Cancel”
- “Open browser again”
- “Server”
- “Official · accounts and relay run on Sigo’s service”
- “Use self-hosted server”
- “Server address”
- “https://sigo.example.com”
- “Use the official server”
- “Continue”
- “My computers”
- “{{machineCount}} / 3 computers · phones and browsers don’t use up a slot”
- “This computer”
- “Remove {{m.name}}”
- “Remove”
- “Install Sigo on another computer and sign in to the same account, and it appears here automatically. Servers without a GUI run”
- “sigo computer link --device-code”
- “.”
- “Devices that can access this computer”
- “Add phone”
- “Pixel 8 just connected to this computer through your account.”
- “That’s me”
- “Not me, revoke”
- “Pixel 8 requests access”
- “Check the verification code on the phone”
- “K7QM-2XFD”
- “· expires in 9 min”
- “Deny”
- “Approve”
- “Revoke”
- “New-device approval”
- “When off, devices signed in to your account can connect directly. When on, even if your account is compromised, new devices must check a short code here before they can get in.”
- “Remove home-mini?”
- “It leaves My computers and frees a slot. To add it back, sign in on that computer again.”

### Script (default data and state-switched copy)

- “MacBook Pro”
- “Linked Nov 2”
- “Offline”
- “Online”
- “CLI sign-in · 1 core · 3 terminals”
- “Last online Nov 21”
- “Offline for 3 days”
- “This computer is linked to ada-lab. Sign in as ada-lab, or remove it from that account’s My computers, then sign in again.”
- “Your account still has an old record of this computer. Remove it from My computers below, and this computer links again.”
- “Could not remove the computer. Check your network and try again.”
- “home-mini signed in again since this list loaded. Close this, check My computers, then try again.”
- “Sigo is still disconnecting home-mini. Try again in a moment.”
- “iPhone 17 Pro”
- “QR code added · Nov 2”
- “Observing dev:web”
- “Pixel 8”
- “Account sign-in · just now”
- “Chrome · work computer”
- “Account sign-in · Oct 28”
- “Get started”
- “Finish signing in in your browser”
- “Sign-in did not finish”
- “Sign in to see your computers on every device, use Bots, and add your phone. Terminals on this computer keep working without an account.”
- “Sigo opened your browser. Come back here when you are done, or cancel to stop waiting.”
- “The browser did not return to Sigo. Check your connection, then try again.”
- “Try again”
- “Sign in”
- “Removing…”
- “Remove computer”
