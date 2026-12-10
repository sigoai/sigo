<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Connected to Sigo (WebDesktopConnected)

- Source: [WebDesktopConnected.dc.html](../WebDesktopConnected.dc.html)
- Source hash: `sha256:6c7b38518dc2556f`
- Page title: Connected to Sigo
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | success / webFailed / oauthFailed | "success" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| state=success / webFailed / oauthFailed | web | implemented | 0 |

State screenshots (run `pnpm design:render WebDesktopConnected` into `docs/design/export/WebDesktopConnected/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=success | dark | `WebDesktopConnected/state-success.dark.png` |
| state=success | light | `WebDesktopConnected/state-success.light.png` |
| state=webFailed | dark | `WebDesktopConnected/state-webFailed.dark.png` |
| state=webFailed | light | `WebDesktopConnected/state-webFailed.light.png` |
| state=oauthFailed | dark | `WebDesktopConnected/state-oauthFailed.dark.png` |
| state=oauthFailed | light | `WebDesktopConnected/state-oauthFailed.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-primary`, `--fg-subtle`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-active`, `--status-active-dim`, `--status-attention-dim`, `--status-done`, `--status-done-dim`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - svg
  - “Sigo”
  - if `{{isSuccess}}`
    - a
      - “A”
      - “alex-chen”
- main
  - section aria-label=“{{heading}}”
    - if `{{isSuccess}}`
      - “A”
      - svg
      - h1 “Connected to Sigo”
      - “alex-chen”
      - “alex@example.com”
      - a “Open Sigo”
      - p
        - “Didn't open?”
        - a “Download Sigo”
      - p “You can close this tab.”
    - if `{{isWebFailed}}`
      - svg
      - h1 “Connected to Sigo”
      - p “Sigo Desktop is ready to open.”
      - div role=“status”
        - svg
        - p “Browser sign-in did not complete. Your desktop app can still finish signing in, and you can sign in to Sigo on the web later.”
      - a “Open Sigo”
      - p
        - “Didn't open?”
        - a “Download Sigo”
      - p “You can close this tab after Sigo opens.”
    - if `{{isOauthFailed}}`
      - svg
      - h1 “Sign-in did not complete”
      - p “Sigo Desktop was not signed in.”
      - div role=“alert”
        - svg
        - p “Authorization was canceled or could not be verified. Sigo Desktop was notified so it stopped waiting.”
      - button type=“button” “Try again”
      - p “You can also start again from Sigo Desktop.”
- footer “Server · Official”

## Copy

### Template

- “Sigo”
- “A”
- “alex-chen”
- “Connected to Sigo”
- “alex@example.com”
- “Open Sigo”
- “Didn't open?”
- “Download Sigo”
- “You can close this tab.”
- “Sigo Desktop is ready to open.”
- “Browser sign-in did not complete. Your desktop app can still finish signing in, and you can sign in to Sigo on the web later.”
- “You can close this tab after Sigo opens.”
- “Sign-in did not complete”
- “Sigo Desktop was not signed in.”
- “Authorization was canceled or could not be verified. Sigo Desktop was notified so it stopped waiting.”
- “Try again”
- “You can also start again from Sigo Desktop.”
- “Server · Official”

### Script (default data and state-switched copy)

- “Sign-in did not complete”
- “Connected to Sigo”
