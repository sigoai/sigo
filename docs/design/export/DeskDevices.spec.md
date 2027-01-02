<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Devices (DeskDevices)

- Source: [DeskDevices.dc.html](../DeskDevices.dc.html)
- Source hash: `sha256:f68271c2a461d313`
- Page title: Desktop · Devices
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `view` | enum | devices / offline / menu / linkComputer / linkTyped / linkWrong / revoked / development / updateBy / listedTwice / notInAccount / newDevice / computer / computerOffline / waiting | "devices" |
| `requireApproval` | boolean | true / false | false |
| `removal` | enum | none / menu / confirm / removing / failed / linkChanged / pending / revokeDevice | "none" |
| `replace` | enum | none / ask / replacing / failed | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, requireApproval=true / false | desktop | partial | 1 |
| platform=desktop, view=devices / revoked / linkComputer / development / updateBy / listedTwice / notInAccount / newDevice | desktop | partial | 0 |
| platform=desktop, view=menu | desktop | partial | 0 |
| platform=desktop, removal=none / confirm / removing / failed / linkChanged / pending | desktop | partial | 0 |
| platform=desktop, removal=menu | desktop | partial | 0 |
| platform=desktop, removal=revokeDevice | desktop | partial | 2 |
| platform=web, requireApproval=true / false | web | partial | 1 |
| platform=web, view=development / updateBy | web | partial | 0 |
| platform=web, view=newDevice | web | partial | 1 |
| platform=web, view=menu / linkComputer / revoked | web | partial | 1 |
| platform=desktop, view=offline / linkTyped / linkWrong | desktop | not-started | 0 |
| platform=desktop, replace=none / ask / replacing / failed | desktop | partial | 0 |
| platform=web, view=devices / offline / linkTyped / linkWrong | web | partial | 1 |
| platform=web, view=computer / computerOffline / waiting | web | partial | 1 |
| platform=web, removal=revokeDevice / confirm / removing / failed / linkChanged / pending | web | partial | 1 |

State screenshots (run `pnpm design:render DeskDevices` into `docs/design/export/DeskDevices/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, requireApproval=true | dark | `DeskDevices/platform-desktop__requireApproval-true.dark.png` |
| platform=desktop, requireApproval=true | light | `DeskDevices/platform-desktop__requireApproval-true.light.png` |
| platform=desktop, requireApproval=false | dark | `DeskDevices/platform-desktop__requireApproval-false.dark.png` |
| platform=desktop, requireApproval=false | light | `DeskDevices/platform-desktop__requireApproval-false.light.png` |
| platform=desktop, view=devices | dark | `DeskDevices/platform-desktop__view-devices.dark.png` |
| platform=desktop, view=devices | light | `DeskDevices/platform-desktop__view-devices.light.png` |
| platform=desktop, view=revoked | dark | `DeskDevices/platform-desktop__view-revoked.dark.png` |
| platform=desktop, view=revoked | light | `DeskDevices/platform-desktop__view-revoked.light.png` |
| platform=desktop, view=linkComputer | dark | `DeskDevices/platform-desktop__view-linkComputer.dark.png` |
| platform=desktop, view=linkComputer | light | `DeskDevices/platform-desktop__view-linkComputer.light.png` |
| platform=desktop, view=development | dark | `DeskDevices/platform-desktop__view-development.dark.png` |
| platform=desktop, view=development | light | `DeskDevices/platform-desktop__view-development.light.png` |
| platform=desktop, view=updateBy | dark | `DeskDevices/platform-desktop__view-updateBy.dark.png` |
| platform=desktop, view=updateBy | light | `DeskDevices/platform-desktop__view-updateBy.light.png` |
| platform=desktop, view=listedTwice | dark | `DeskDevices/platform-desktop__view-listedTwice.dark.png` |
| platform=desktop, view=listedTwice | light | `DeskDevices/platform-desktop__view-listedTwice.light.png` |
| platform=desktop, view=notInAccount | dark | `DeskDevices/platform-desktop__view-notInAccount.dark.png` |
| platform=desktop, view=notInAccount | light | `DeskDevices/platform-desktop__view-notInAccount.light.png` |
| platform=desktop, view=newDevice | dark | `DeskDevices/platform-desktop__view-newDevice.dark.png` |
| platform=desktop, view=newDevice | light | `DeskDevices/platform-desktop__view-newDevice.light.png` |
| platform=desktop, view=menu | dark | `DeskDevices/platform-desktop__view-menu.dark.png` |
| platform=desktop, view=menu | light | `DeskDevices/platform-desktop__view-menu.light.png` |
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
| platform=desktop, removal=menu | dark | `DeskDevices/platform-desktop__removal-menu.dark.png` |
| platform=desktop, removal=menu | light | `DeskDevices/platform-desktop__removal-menu.light.png` |
| platform=desktop, removal=revokeDevice | dark | `DeskDevices/platform-desktop__removal-revokeDevice.dark.png` |
| platform=desktop, removal=revokeDevice | light | `DeskDevices/platform-desktop__removal-revokeDevice.light.png` |
| platform=web, requireApproval=true | dark | `DeskDevices/platform-web__requireApproval-true.dark.png` |
| platform=web, requireApproval=true | light | `DeskDevices/platform-web__requireApproval-true.light.png` |
| platform=web, requireApproval=false | dark | `DeskDevices/platform-web__requireApproval-false.dark.png` |
| platform=web, requireApproval=false | light | `DeskDevices/platform-web__requireApproval-false.light.png` |
| platform=web, view=development | dark | `DeskDevices/platform-web__view-development.dark.png` |
| platform=web, view=development | light | `DeskDevices/platform-web__view-development.light.png` |
| platform=web, view=updateBy | dark | `DeskDevices/platform-web__view-updateBy.dark.png` |
| platform=web, view=updateBy | light | `DeskDevices/platform-web__view-updateBy.light.png` |
| platform=web, view=newDevice | dark | `DeskDevices/platform-web__view-newDevice.dark.png` |
| platform=web, view=newDevice | light | `DeskDevices/platform-web__view-newDevice.light.png` |
| platform=web, view=menu | dark | `DeskDevices/platform-web__view-menu.dark.png` |
| platform=web, view=menu | light | `DeskDevices/platform-web__view-menu.light.png` |
| platform=web, view=linkComputer | dark | `DeskDevices/platform-web__view-linkComputer.dark.png` |
| platform=web, view=linkComputer | light | `DeskDevices/platform-web__view-linkComputer.light.png` |
| platform=web, view=revoked | dark | `DeskDevices/platform-web__view-revoked.dark.png` |
| platform=web, view=revoked | light | `DeskDevices/platform-web__view-revoked.light.png` |
| platform=desktop, view=offline | dark | `DeskDevices/platform-desktop__view-offline.dark.png` |
| platform=desktop, view=offline | light | `DeskDevices/platform-desktop__view-offline.light.png` |
| platform=desktop, view=linkTyped | dark | `DeskDevices/platform-desktop__view-linkTyped.dark.png` |
| platform=desktop, view=linkTyped | light | `DeskDevices/platform-desktop__view-linkTyped.light.png` |
| platform=desktop, view=linkWrong | dark | `DeskDevices/platform-desktop__view-linkWrong.dark.png` |
| platform=desktop, view=linkWrong | light | `DeskDevices/platform-desktop__view-linkWrong.light.png` |
| platform=desktop, replace=none | dark | `DeskDevices/platform-desktop__replace-none.dark.png` |
| platform=desktop, replace=none | light | `DeskDevices/platform-desktop__replace-none.light.png` |
| platform=desktop, replace=ask | dark | `DeskDevices/platform-desktop__replace-ask.dark.png` |
| platform=desktop, replace=ask | light | `DeskDevices/platform-desktop__replace-ask.light.png` |
| platform=desktop, replace=replacing | dark | `DeskDevices/platform-desktop__replace-replacing.dark.png` |
| platform=desktop, replace=replacing | light | `DeskDevices/platform-desktop__replace-replacing.light.png` |
| platform=desktop, replace=failed | dark | `DeskDevices/platform-desktop__replace-failed.dark.png` |
| platform=desktop, replace=failed | light | `DeskDevices/platform-desktop__replace-failed.light.png` |
| platform=web, view=devices | dark | `DeskDevices/platform-web__view-devices.dark.png` |
| platform=web, view=devices | light | `DeskDevices/platform-web__view-devices.light.png` |
| platform=web, view=offline | dark | `DeskDevices/platform-web__view-offline.dark.png` |
| platform=web, view=offline | light | `DeskDevices/platform-web__view-offline.light.png` |
| platform=web, view=linkTyped | dark | `DeskDevices/platform-web__view-linkTyped.dark.png` |
| platform=web, view=linkTyped | light | `DeskDevices/platform-web__view-linkTyped.light.png` |
| platform=web, view=linkWrong | dark | `DeskDevices/platform-web__view-linkWrong.dark.png` |
| platform=web, view=linkWrong | light | `DeskDevices/platform-web__view-linkWrong.light.png` |
| platform=web, view=computer | dark | `DeskDevices/platform-web__view-computer.dark.png` |
| platform=web, view=computer | light | `DeskDevices/platform-web__view-computer.light.png` |
| platform=web, view=computerOffline | dark | `DeskDevices/platform-web__view-computerOffline.dark.png` |
| platform=web, view=computerOffline | light | `DeskDevices/platform-web__view-computerOffline.light.png` |
| platform=web, view=waiting | dark | `DeskDevices/platform-web__view-waiting.dark.png` |
| platform=web, view=waiting | light | `DeskDevices/platform-web__view-waiting.light.png` |
| platform=web, removal=revokeDevice | dark | `DeskDevices/platform-web__removal-revokeDevice.dark.png` |
| platform=web, removal=revokeDevice | light | `DeskDevices/platform-web__removal-revokeDevice.light.png` |
| platform=web, removal=confirm | dark | `DeskDevices/platform-web__removal-confirm.dark.png` |
| platform=web, removal=confirm | light | `DeskDevices/platform-web__removal-confirm.light.png` |
| platform=web, removal=removing | dark | `DeskDevices/platform-web__removal-removing.dark.png` |
| platform=web, removal=removing | light | `DeskDevices/platform-web__removal-removing.light.png` |
| platform=web, removal=failed | dark | `DeskDevices/platform-web__removal-failed.dark.png` |
| platform=web, removal=failed | light | `DeskDevices/platform-web__removal-failed.light.png` |
| platform=web, removal=linkChanged | dark | `DeskDevices/platform-web__removal-linkChanged.dark.png` |
| platform=web, removal=linkChanged | light | `DeskDevices/platform-web__removal-linkChanged.light.png` |
| platform=web, removal=pending | dark | `DeskDevices/platform-web__removal-pending.dark.png` |
| platform=web, removal=pending | light | `DeskDevices/platform-web__removal-pending.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}})
- **DeskSettingsNav** (theme={{theme}}, page=devices, platform={{platform}}, device-waiting={{navWaits}})

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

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
    - if `{{inside}}`
      - button aria-label=“{{backTo}}” type=“button”
        - svg
    - h1 “{{title}}”
    - if `{{canAddPhone}}`
      - a → DeskAddPhone
        - svg
        - “Add phone”
    - if `{{onDevices}}`
      - button aria-label=“More” type=“button”
        - svg
      - if `{{pageMenu}}`
        - div role=“menu” aria-label=“More”
          - button role=“menuitem” type=“button” “Server without a screen…”
    - if `{{isWeb}}`
      - button aria-label=“Close Settings” type=“button”
        - svg
  - main
    - if `{{onRevoked}}`
      - section aria-label=“Revoked”
        - “Old phone”
        - “Oct 14”
        - button type=“button” “Restore”
    - if `{{request}}`
      - div role=“status”
        - “iPhone wants to connect”
        - “Approve only if its screen shows”
        - “K7QM-2XFD”
        - button type=“button” “Deny”
        - button type=“button” “Approve”
    - if `{{newDevice}}`
      - div role=“status”
        - “iPhone just connected. Was that you?”
        - “It can open this computer now.”
        - button type=“button” “It was me”
        - button type=“button” “Disconnect it”
    - if `{{note}}`
      - div role=“status”
        - “{{noteTitle}}”
        - “{{noteWhy}}”
        - button type=“button” “{{noteFix}}”
    - if `{{onDevices}}`
      - section
        - h2
          - “Computers”
          - if `{{quota}}` “{{quota}}”
        - each `{{computers}}` as `d`
          - svg
          - “{{d.name}}”
          - if `{{d.waits}}`
            - span role=“img” aria-label=“A device waits for you”
          - “{{d.state}}”
          - if `{{d.go}}`
            - svg
          - if `{{d.more}}`
            - button aria-label=“More for {{d.name}}” type=“button”
              - svg
      - if `{{hasDevelopment}}`
        - section
          - h2 “Development”
          - each `{{development}}` as `d`
            - svg
            - “{{d.name}}”
            - if `{{d.waits}}`
              - span role=“img” aria-label=“A device waits for you”
            - “{{d.state}}”
            - if `{{d.go}}`
              - svg
            - if `{{d.more}}`
              - button aria-label=“More for {{d.name}}” type=“button”
                - svg
    - if `{{showAccess}}`
      - section
        - h2 “Phones and browsers”
        - each `{{devices}}` as `d`
          - svg
          - “{{d.name}}”
          - “{{d.state}}”
          - button aria-label=“More for {{d.name}}” type=“button”
            - svg
          - if `{{d.menu}}`
            - div role=“menu” aria-label=“{{d.name}}”
              - p “Added with a QR code on Nov 2”
              - button role=“menuitem” type=“button” “Revoke…”
        - if `{{hasRevoked}}`
          - a
            - “Revoked”
            - “1”
            - svg
      - section
        - label “Ask before a new device connects”
        - button role=“switch” aria-checked=“{{approvalOn}}” type=“button”
    - if `{{away}}`
      - p “vps-tokyo is offline. Its phones and browsers show here when it is back.”
      - section
        - “Remove it from your account”
        - button type=“button” “Remove…”
    - if `{{canLeave}}`
      - section
        - “Sign out of MacBook Pro”
        - “This browser asks again the next time.”
        - button type=“button” “Sign out”
  - if `{{revoking}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Revoke iPhone?”
      - p “It disconnects now and can't open this computer until you restore it from Revoked. From then on, a new device waits for your approval. The device stays signed in to your account.”
      - button type=“button” “Cancel”
      - button type=“button”
        - “Revoke”
        - “⌘⏎”
  - if `{{linking}}`
    - div role=“dialog” aria-modal=“true”
      - h2 “Add a server without a screen”
      - p “Run this on the server, then type the code it shows.”
      - code “sigo computer link --device-code”
      - button type=“button” “Copy”
      - label “Code”
      - input
      - if `{{codeError}}`
        - p role=“alert” “{{codeError}}”
      - button type=“button” “Cancel”
      - button type=“button”
        - “Add server”
        - “⌘⏎”
  - if `{{replacing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Replace MacBook Pro 2?”
      - p “It leaves your account and your phone can't reach it any more. Everything on it stays, and its agents keep running.”
      - if `{{replaceError}}`
        - p role=“alert” “{{replaceError}}”
      - button type=“button” “Cancel”
      - button type=“button”
        - if `{{replaceWorks}}`
          - svg
        - “{{replaceLabel}}”
        - if `{{replaceIdle}}` “⌘⏎”
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove vps-tokyo?”
      - p “It leaves your account. Everything on it stays, and signing in there adds it again.”
      - if `{{removeError}}`
        - p role=“alert” “{{removeError}}”
      - button type=“button” “{{leave}}”
      - if `{{canRemove}}`
        - button type=“button”
          - if `{{working}}`
            - svg
          - “{{removeLabel}}”
          - if `{{idle}}` “⌘⏎”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Add phone”
- “More”
- “Server without a screen…”
- “Revoked”
- “Old phone”
- “Oct 14”
- “Restore”
- “iPhone wants to connect”
- “Approve only if its screen shows”
- “K7QM-2XFD”
- “Deny”
- “Approve”
- “iPhone just connected. Was that you?”
- “It can open this computer now.”
- “It was me”
- “Disconnect it”
- “Computers”
- “A device waits for you”
- “More for {{d.name}}”
- “Development”
- “Phones and browsers”
- “Added with a QR code on Nov 2”
- “Revoke…”
- “1”
- “Ask before a new device connects”
- “vps-tokyo is offline. Its phones and browsers show here when it is back.”
- “Remove it from your account”
- “Remove…”
- “Sign out of MacBook Pro”
- “This browser asks again the next time.”
- “Sign out”
- “Revoke iPhone?”
- “It disconnects now and can't open this computer until you restore it from Revoked. From then on, a new device waits for your approval. The device stays signed in to your account.”
- “Cancel”
- “Revoke”
- “⌘⏎”
- “Add a server without a screen”
- “Run this on the server, then type the code it shows.”
- “sigo computer link --device-code”
- “Copy”
- “Code”
- “Add server”
- “Replace MacBook Pro 2?”
- “It leaves your account and your phone can't reach it any more. Everything on it stays, and its agents keep running.”
- “Remove vps-tokyo?”
- “It leaves your account. Everything on it stays, and signing in there adds it again.”

### Script (default data and state-switched copy)

- “M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM2 20h20”
- “M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01”
- “M4.5 9h15a1.5 1.5 0 0 1 1.5 1.5v3a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 13.5v-3A1.5 1.5 0 0 1 4.5 9zM17.5 12h.01”
- “M5 4h14a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM5 13h14a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM8 7.5h.01M8 16.5h.01”
- “M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01”
- “M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M2 12h20M12 2c3.5 3.5 3.5 16.5 0 20M12 2c-3.5 3.5-3.5 16.5 0 20”
- “MacBook Pro”
- “This computer”
- “MacBook Pro 2”
- “Mac mini”
- “Update Sigo by Jan 24”
- “Offline for 3 days”
- “MacBook Pro (main)”
- “MacBook Pro (feat-sigo-13)”
- “Offline for 2 days”
- “This computer is listed twice”
- “Another Sigo on it is running too, as MacBook Pro 2.”
- “Keep this one…”
- “This computer is not in your account”
- “Another Sigo running on it has its place.”
- “Use this one…”
- “Used 2 days ago”
- “Chrome”
- “Used Dec 12”
- “It was not removed. Check your network, then try again.”
- “vps-tokyo came back online just now, so it was not removed.”
- “vps-tokyo is still signing off. Try again in a minute.”
- “Back to MacBook Pro”
- “Back to Devices”
- “of 10”
- “Revoked”
- “Devices”
- “It was not replaced. Check your network, then try again.”
- “Replacing…”
- “Replace”
- “Removing…”
- “Remove”
- “Close”
- “Cancel”
- “K7QM-2XFB”
- “K7QM-2XFD”
- “No server shows this code. Check it, or run the command again.”
