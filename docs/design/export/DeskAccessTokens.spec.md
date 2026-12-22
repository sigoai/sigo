<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Personal access tokens (DeskAccessTokens)

- Source: [DeskAccessTokens.dc.html](../DeskAccessTokens.dc.html)
- Source hash: `sha256:1d78cfc50ba4c838`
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
| `view` | enum | empty / list / create / noExpiry / created / revoke / limit / loading / error | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, view=empty / list / create / noExpiry / created / revoke / limit | desktop | partial | 1 |
| platform=web, view=empty / list / create / noExpiry / created / revoke / limit | web | implemented | 1 |
| platform=desktop, view=loading / error | desktop | partial | 0 |
| platform=web, view=loading / error | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskAccessTokens` into `docs/design/export/DeskAccessTokens/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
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

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)
- **DeskSettingsNav** (theme={{theme}}, page=tokens, platform={{platform}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-pane`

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
    - h1 “Personal access tokens”
    - if `{{isWeb}}`
      - button aria-label=“Close settings” type=“button”
        - svg
  - main
    - p
      - “Let scripts, CI, and the”
      - code “sigo”
      - “CLI sign in to your account without a browser”
    - if `{{isLoading}}`
      - section aria-label=“Loading tokens”
        - h2 “Tokens”
        - each `{{skeletons}}` as `k`
    - if `{{isError}}`
      - section
        - h2 “Tokens”
        - div role=“alert”
          - “Couldn't load Personal access tokens”
          - “Check your network, then try again”
          - button type=“button” “Try again”
    - if `{{isEmpty}}`
      - section aria-label=“No tokens”
        - h2 “No Personal access tokens yet”
        - p “Create one for each script, CI pipeline, or server, so you can revoke it on its own later.”
        - button type=“button” “Create token…”
      - section
        - h2 “How to use a token”
        - each `{{usage}}` as `u`
          - “{{u.title}}”
          - code “{{u.code}}”
    - if `{{hasList}}`
      - section
        - h2 “Tokens”
        - “{{countLabel}}”
        - button type=“button”
          - svg
          - “Create token…”
        - ul aria-label=“Personal access tokens”
          - each `{{tokens}}` as `t`
            - li title=“Created {{t.created}}”
              - “{{t.name}}”
              - code “{{t.prefix}}”
              - if `{{t.soon}}`
              - “{{t.first}}”
              - “· {{t.second}}”
              - button aria-label=“{{t.actionLabel}}” type=“button” “{{t.action}}”
      - if `{{hasExpired}}`
        - section
          - h2 “Expired”
          - ul aria-label=“Expired tokens”
            - each `{{expiredTokens}}` as `t`
              - li title=“Created {{t.created}}”
                - “{{t.name}}”
                - code “{{t.prefix}}”
                - if `{{t.soon}}`
                - “{{t.first}}”
                - “· {{t.second}}”
                - button aria-label=“{{t.actionLabel}}” type=“button” “{{t.action}}”
      - p
        - “Send a token as”
        - code “Authorization: Bearer”
        - “, or link a computer with”
        - code “sigo computer link --token”
  - if `{{creating}}`
    - form role=“dialog” aria-modal=“true”
      - h2 “Create Personal access token”
      - label
        - “Name”
        - “GitHub Actions deploy”
        - “What will use this token? Up to 64 characters”
      - “Expiration”
      - div role=“radiogroup”
        - each `{{expiries}}` as `e`
          - button role=“radio” aria-checked=“{{e.checked}}” type=“button” “{{e.label}}”
      - if `{{hasExpiry}}` “Expires on Mar 9, 2027”
      - if `{{noExpiry}}`
        - span role=“note”
          - svg
          - “This token never expires. If it leaks, it keeps working until you revoke it. Choose an expiry unless a long-running server needs this token.”
      - p role=“note”
        - svg
        - “Treat it like a password: it signs in as you. It can't manage tokens, sign-in methods, or your account, and never makes a device trusted.”
      - if `{{atLimit}}`
        - p role=“alert”
          - svg
          - “You already have 50 active tokens, the most an account can have. Revoke one you no longer use, then try again.”
      - button type=“button” “Cancel”
      - button type=“submit” “Create token”
  - if `{{created}}`
    - div role=“dialog” aria-modal=“true”
      - h2 “Copy your new token”
      - p
        - “GitHub Actions deploy · expires Mar 9, 2027. Store it in a secrets manager or your CI’s secrets.”
        - “You won't be able to see it again.”
      - code aria-label=“Personal access token” “{{fullToken}}”
      - button type=“button”
        - svg
        - “Copy”
      - each `{{snippets}}` as `s`
        - “{{s.title}}”
        - code “{{s.code}}”
        - button aria-label=“{{s.copyLabel}}” type=“button”
          - svg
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
- “Personal access tokens”
- “Close settings”
- “Let scripts, CI, and the”
- “sigo”
- “CLI sign in to your account without a browser”
- “Loading tokens”
- “Tokens”
- “Couldn't load Personal access tokens”
- “Check your network, then try again”
- “Try again”
- “No tokens”
- “No Personal access tokens yet”
- “Create one for each script, CI pipeline, or server, so you can revoke it on its own later.”
- “Create token…”
- “How to use a token”
- “Created {{t.created}}”
- “· {{t.second}}”
- “Expired”
- “Expired tokens”
- “Send a token as”
- “Authorization: Bearer”
- “, or link a computer with”
- “sigo computer link --token”
- “Create Personal access token”
- “Name”
- “GitHub Actions deploy”
- “What will use this token? Up to 64 characters”
- “Expiration”
- “Expires on Mar 9, 2027”
- “This token never expires. If it leaks, it keeps working until you revoke it. Choose an expiry unless a long-running server needs this token.”
- “Treat it like a password: it signs in as you. It can't manage tokens, sign-in methods, or your account, and never makes a device trusted.”
- “You already have 50 active tokens, the most an account can have. Revoke one you no longer use, then try again.”
- “Cancel”
- “Create token”
- “Copy your new token”
- “GitHub Actions deploy · expires Mar 9, 2027. Store it in a secrets manager or your CI’s secrets.”
- “You won't be able to see it again.”
- “Personal access token”
- “Copy”
- “Done”
- “Revoke GitHub Actions deploy?”
- “Scripts and apps using this token stop working immediately. This can't be undone.”
- “Revoke token”

### Script (default data and state-switched copy)

- “Ab3xK9mQ2vLr7TzW4nYp8sHc1dFg6j”
- “0eXq2B”
- “GitHub Actions deploy”
- “Ab3x”
- “Nov 12”
- “Last used 2 hours ago”
- “Expires Feb 10, 2027”
- “staging agent”
- “Q7mK”
- “Oct 3”
- “Last used 5 minutes ago”
- “Never expires”
- “nightly backup”
- “r2Vd”
- “Sep 13”
- “Last used yesterday”
- “Expires in 3 days”
- “vps-tokyo setup”
- “Lp9e”
- “Dec 8”
- “Never used”
- “Expires Jan 7, 2027”
- “old laptop CI”
- “9fTz”
- “Aug 30”
- “Last used Nov 28”
- “Expired Nov 28”
- “Never”
- “Yesterday”
- “In”
- “Delete”
- “Revoke…”
- “Revoke”
- “Link a computer without a browser”
- “sigo computer link --token <token>”
- “Or set it in the environment for scripts and CI”
- “SIGO_TOKEN=<token> sigo computer link”
- “Call the Sigo API”
- “Authorization: Bearer <token>”
- “No expiry”
- “Link a computer”
- “sigo computer link --token”
- “Copy sigo computer link command”
- “Scripts and CI”
- “SIGO_TOKEN=”
- “Copy SIGO_TOKEN line”
