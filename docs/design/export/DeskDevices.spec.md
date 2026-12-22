<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Devices (DeskDevices)

- Source: [DeskDevices.dc.html](../DeskDevices.dc.html)
- Source hash: `sha256:eef69a6ea05f1b00`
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
| `view` | enum | devices / menu / linkComputer / revoked | "devices" |
| `requireApproval` | boolean | true / false | false |
| `removal` | enum | none / menu / confirm / removing / failed / linkChanged / pending / revokeDevice | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, requireApproval=true / false | desktop | partial | 1 |
| platform=desktop, view=devices / revoked / linkComputer | desktop | partial | 0 |
| platform=desktop, view=menu | desktop | partial | 0 |
| platform=desktop, removal=none / confirm / removing / failed / linkChanged / pending | desktop | partial | 0 |
| platform=desktop, removal=menu | desktop | partial | 0 |
| platform=desktop, removal=revokeDevice | desktop | partial | 1 |
| platform=web, requireApproval=true / false | web | partial | 0 |
| platform=web, view=menu / linkComputer / revoked | web | not-started | 0 |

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
| platform=web, view=menu | dark | `DeskDevices/platform-web__view-menu.dark.png` |
| platform=web, view=menu | light | `DeskDevices/platform-web__view-menu.light.png` |
| platform=web, view=linkComputer | dark | `DeskDevices/platform-web__view-linkComputer.dark.png` |
| platform=web, view=linkComputer | light | `DeskDevices/platform-web__view-linkComputer.light.png` |
| platform=web, view=revoked | dark | `DeskDevices/platform-web__view-revoked.dark.png` |
| platform=web, view=revoked | light | `DeskDevices/platform-web__view-revoked.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}})
- **DeskSettingsNav** (theme={{theme}}, page=account, platform={{platform}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-pane`, `--surface-popover`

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
    - button aria-label=“Back to {{backTo}}” type=“button”
      - svg
    - h1 “{{title}}”
    - if `{{onDevices}}`
      - a → DeskAddPhone
        - svg
        - “Add phone”
      - button aria-label=“More” type=“button”
        - svg
      - if `{{pageMenu}}`
        - div role=“menu” aria-label=“More”
          - button role=“menuitem” type=“button” “Link a computer with a code…”
    - if `{{isWeb}}`
      - button aria-label=“Close Settings” type=“button”
        - svg
  - main
    - if `{{onRevoked}}`
      - section aria-label=“Revoked”
        - “old-phone-01”
        - “Oct 14”
        - button type=“button” “Restore”
    - if `{{onDevices}}`
      - if `{{request}}`
        - div role=“status”
          - “Pixel 8 wants to connect”
          - “Its screen should show”
          - “K7QM-2XFD”
          - button type=“button” “Deny”
          - button type=“button” “Approve”
      - section
        - h2
          - “Computers”
          - “3 of 3”
        - each `{{computers}}` as `d`
          - svg
          - “{{d.name}}”
          - “{{d.state}}”
          - if `{{d.more}}`
            - button aria-label=“More for {{d.name}}” type=“button”
              - svg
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
              - p “Added with a QR code, Nov 2”
              - button role=“menuitem” type=“button” “Revoke…”
        - if `{{hasRevoked}}`
          - a
            - “Revoked”
            - “1”
            - svg
      - section
        - label “Ask before a new device connects”
        - button role=“switch” aria-checked=“{{approvalOn}}” type=“button”
  - if `{{revoking}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Revoke iPhone 17 Pro?”
      - p “It disconnects now and can't open this computer until you restore it from Revoked.”
      - button type=“button” “Cancel”
      - button type=“button” “Revoke”
  - if `{{linking}}`
    - div role=“dialog” aria-modal=“true”
      - h2 “Link a computer with a code”
      - p “For one without a browser. Run sigo computer link --device-code there.”
      - label “Code”
      - input placeholder=“ABCD-2345”
      - button type=“button” “Cancel”
      - button type=“button” “Deny”
      - button type=“button” “Approve”
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove home-mini?”
      - p “To add it back, sign in on that computer again.”
      - if `{{removeError}}`
        - p role=“alert” “{{removeError}}”
      - button type=“button” “Cancel”
      - button type=“button” “{{removeLabel}}”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Back to {{backTo}}”
- “Add phone”
- “More”
- “Link a computer with a code…”
- “Revoked”
- “old-phone-01”
- “Oct 14”
- “Restore”
- “Pixel 8 wants to connect”
- “Its screen should show”
- “K7QM-2XFD”
- “Deny”
- “Approve”
- “Computers”
- “3 of 3”
- “More for {{d.name}}”
- “Phones and browsers”
- “Added with a QR code, Nov 2”
- “Revoke…”
- “1”
- “Ask before a new device connects”
- “Revoke iPhone 17 Pro?”
- “It disconnects now and can't open this computer until you restore it from Revoked.”
- “Cancel”
- “Revoke”
- “Link a computer with a code”
- “For one without a browser. Run sigo computer link --device-code there.”
- “Code”
- “ABCD-2345”
- “Remove home-mini?”
- “To add it back, sign in on that computer again.”

### Script (default data and state-switched copy)

- “M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM2 20h20”
- “M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01”
- “M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M2 12h20M12 2c3.5 3.5 3.5 16.5 0 20M12 2c-3.5 3.5-3.5 16.5 0 20”
- “MacBook Pro”
- “This computer”
- “Offline for 3 days”
- “iPhone 17 Pro”
- “Observing dev:web”
- “Pixel 8”
- “Chrome on work computer”
- “Couldn't remove it. Check your network, then try again”
- “home-mini signed in again just now. Close this and check the list”
- “Sigo is still disconnecting home-mini. Try again in a moment”
- “Revoked”
- “Devices”
- “Account”
- “Removing…”
- “Remove”
