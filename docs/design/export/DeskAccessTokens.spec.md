<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Personal access tokens (DeskAccessTokens)

- Source: [DeskAccessTokens.dc.html](../DeskAccessTokens.dc.html)
- Source hash: `sha256:bc81d0290deb4d4b`
- Page title: Desktop · Personal access tokens
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `view` | enum | empty / list / menu / create / noExpiry / created / revoke / limit / loading / error | "empty" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, view=menu | desktop | partial | 0 |
| platform=web, view=menu | web | not-started | 0 |
| platform=desktop, view=empty / list / create / noExpiry / created / revoke / limit | desktop | partial | 0 |
| platform=web, view=empty / list / create / noExpiry / created / revoke / limit | web | partial | 1 |
| platform=desktop, view=loading / error | desktop | partial | 0 |
| platform=web, view=loading / error | web | partial | 0 |

State screenshots (run `pnpm design:render DeskAccessTokens` into `docs/design/export/DeskAccessTokens/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, view=menu | dark | `DeskAccessTokens/platform-desktop__view-menu.dark.png` |
| platform=desktop, view=menu | light | `DeskAccessTokens/platform-desktop__view-menu.light.png` |
| platform=web, view=menu | dark | `DeskAccessTokens/platform-web__view-menu.dark.png` |
| platform=web, view=menu | light | `DeskAccessTokens/platform-web__view-menu.light.png` |
| platform=desktop, view=empty | dark | `DeskAccessTokens/platform-desktop__view-empty.dark.png` |
| platform=desktop, view=empty | light | `DeskAccessTokens/platform-desktop__view-empty.light.png` |
| platform=desktop, view=list | dark | `DeskAccessTokens/platform-desktop__view-list.dark.png` |
| platform=desktop, view=list | light | `DeskAccessTokens/platform-desktop__view-list.light.png` |
| platform=desktop, view=create | dark | `DeskAccessTokens/platform-desktop__view-create.dark.png` |
| platform=desktop, view=create | light | `DeskAccessTokens/platform-desktop__view-create.light.png` |
| platform=desktop, view=noExpiry | dark | `DeskAccessTokens/platform-desktop__view-noExpiry.dark.png` |
| platform=desktop, view=noExpiry | light | `DeskAccessTokens/platform-desktop__view-noExpiry.light.png` |
| platform=desktop, view=created | dark | `DeskAccessTokens/platform-desktop__view-created.dark.png` |
| platform=desktop, view=created | light | `DeskAccessTokens/platform-desktop__view-created.light.png` |
| platform=desktop, view=revoke | dark | `DeskAccessTokens/platform-desktop__view-revoke.dark.png` |
| platform=desktop, view=revoke | light | `DeskAccessTokens/platform-desktop__view-revoke.light.png` |
| platform=desktop, view=limit | dark | `DeskAccessTokens/platform-desktop__view-limit.dark.png` |
| platform=desktop, view=limit | light | `DeskAccessTokens/platform-desktop__view-limit.light.png` |
| platform=web, view=empty | dark | `DeskAccessTokens/platform-web__view-empty.dark.png` |
| platform=web, view=empty | light | `DeskAccessTokens/platform-web__view-empty.light.png` |
| platform=web, view=list | dark | `DeskAccessTokens/platform-web__view-list.dark.png` |
| platform=web, view=list | light | `DeskAccessTokens/platform-web__view-list.light.png` |
| platform=web, view=create | dark | `DeskAccessTokens/platform-web__view-create.dark.png` |
| platform=web, view=create | light | `DeskAccessTokens/platform-web__view-create.light.png` |
| platform=web, view=noExpiry | dark | `DeskAccessTokens/platform-web__view-noExpiry.dark.png` |
| platform=web, view=noExpiry | light | `DeskAccessTokens/platform-web__view-noExpiry.light.png` |
| platform=web, view=created | dark | `DeskAccessTokens/platform-web__view-created.dark.png` |
| platform=web, view=created | light | `DeskAccessTokens/platform-web__view-created.light.png` |
| platform=web, view=revoke | dark | `DeskAccessTokens/platform-web__view-revoke.dark.png` |
| platform=web, view=revoke | light | `DeskAccessTokens/platform-web__view-revoke.light.png` |
| platform=web, view=limit | dark | `DeskAccessTokens/platform-web__view-limit.dark.png` |
| platform=web, view=limit | light | `DeskAccessTokens/platform-web__view-limit.light.png` |
| platform=desktop, view=loading | dark | `DeskAccessTokens/platform-desktop__view-loading.dark.png` |
| platform=desktop, view=loading | light | `DeskAccessTokens/platform-desktop__view-loading.light.png` |
| platform=desktop, view=error | dark | `DeskAccessTokens/platform-desktop__view-error.dark.png` |
| platform=desktop, view=error | light | `DeskAccessTokens/platform-desktop__view-error.light.png` |
| platform=web, view=loading | dark | `DeskAccessTokens/platform-web__view-loading.dark.png` |
| platform=web, view=loading | light | `DeskAccessTokens/platform-web__view-loading.light.png` |
| platform=web, view=error | dark | `DeskAccessTokens/platform-web__view-error.dark.png` |
| platform=web, view=error | light | `DeskAccessTokens/platform-web__view-error.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}})
- **DeskSettingsNav** (theme={{theme}}, page=account, platform={{platform}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-pane`, `--surface-popover`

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
    - button aria-label=“Back to Account” type=“button”
      - svg
    - h1 “Personal access tokens”
    - if `{{hasList}}`
      - button type=“button”
        - svg
        - “Create token”
    - if `{{isWeb}}`
      - button aria-label=“Close Settings” type=“button”
        - svg
  - main
    - if `{{isEmpty}}`
      - p “Let a script or a server sign in as you, without a browser”
      - button type=“button” “Create token”
    - if `{{isLoading}}`
      - section aria-label=“Loading tokens”
        - each `{{bars}}` as `b`
    - if `{{isError}}`
      - div role=“alert”
        - “Couldn't load your tokens”
        - “Check your network”
        - button type=“button” “Try again”
    - if `{{hasList}}`
      - ul aria-label=“Personal access tokens”
        - each `{{tokens}}` as `t`
          - li
            - “{{t.name}}”
            - “{{t.word}}”
            - button aria-label=“More for {{t.name}}” type=“button”
              - svg
            - if `{{t.menu}}`
              - div role=“menu” aria-label=“{{t.name}}”
                - p
                  - “sigo_pat_Ab3x…”
                  - “Created Nov 12, expires Feb 10”
                - button role=“menuitem” type=“button” “Revoke…”
  - if `{{creating}}`
    - form role=“dialog” aria-modal=“true”
      - h2 “Create token”
      - label “What will use it”
      - input type=“text”
      - “Expires”
      - “{{expiryHelp}}”
      - button type=“button”
        - “{{expiry}}”
        - svg
      - p
        - if `{{noExpiry}}` “If it leaks, it works until you revoke it.”
        - “It signs in as you, so treat it like a password. It can't manage tokens or your account”
      - if `{{atLimit}}`
        - p role=“alert” “You have 50 tokens, the most an account can have. Revoke one first”
      - button type=“button” “Cancel”
      - button type=“submit” “Create”
  - if `{{created}}`
    - div role=“dialog” aria-modal=“true”
      - h2 “Copy your token now”
      - p “You won't be able to see it again.”
      - code aria-label=“Personal access token” “{{fullToken}}”
      - button type=“button” “Copy”
      - “Link a computer”
      - “{{linkCommand}}”
      - button type=“button” “Copy command”
      - “Scripts and CI”
      - “SIGO_TOKEN=…”
      - button type=“button” “Copy line”
      - button type=“button” “Done”
  - if `{{revoking}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Revoke GitHub Actions deploy?”
      - p “Scripts and apps using this token stop working immediately. This can't be undone.”
      - button type=“button” “Cancel”
      - button type=“button” “Revoke token”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Back to Account”
- “Personal access tokens”
- “Create token”
- “Let a script or a server sign in as you, without a browser”
- “Loading tokens”
- “Couldn't load your tokens”
- “Check your network”
- “Try again”
- “More for {{t.name}}”
- “sigo_pat_Ab3x…”
- “Created Nov 12, expires Feb 10”
- “Revoke…”
- “What will use it”
- “Expires”
- “If it leaks, it works until you revoke it.”
- “It signs in as you, so treat it like a password. It can't manage tokens or your account”
- “You have 50 tokens, the most an account can have. Revoke one first”
- “Cancel”
- “Create”
- “Copy your token now”
- “You won't be able to see it again.”
- “Personal access token”
- “Copy”
- “Link a computer”
- “Copy command”
- “Scripts and CI”
- “SIGO_TOKEN=…”
- “Copy line”
- “Done”
- “Revoke GitHub Actions deploy?”
- “Scripts and apps using this token stop working immediately. This can't be undone.”
- “Revoke token”

### Script (default data and state-switched copy)

- “Ab3xK9mQ2vLr7TzW4nYp8sHc1dFg6j”
- “0eXq2B”
- “GitHub Actions deploy”
- “Used today”
- “staging agent”
- “nightly backup”
- “Expires in 3 days”
- “vps-tokyo setup”
- “Never used”
- “old laptop CI”
- “Expired”
- “Never”
- “In 90 days”
- “Mar 22, 2027”
- “sigo computer link --token …”
