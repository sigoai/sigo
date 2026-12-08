<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Sign in (WebPair)

- Source: [WebPair.dc.html](../WebPair.dc.html)
- Source hash: `sha256:c3a90131202259a3`
- Page title: Sign in to Sigo
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| — | web | implemented | 0 |

State screenshots (run `pnpm design:render WebPair` into `docs/design/export/WebPair/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `WebPair/default.dark.png` |
| default | light | `WebPair/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-regular`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-panel`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - svg
  - “Sigo”
- h1 “Sign in to Sigo”
- p “After signing in, you can see every computer on your account and open a terminal to keep working.”
- button type=“button”
  - svg
  - “Continue with GitHub”
- button type=“button”
  - svg
  - “Continue with Google”
- ul
  - li
    - svg
    - “Terminal content is end-to-end encrypted; the Relay and we cannot see it.”
  - li
    - svg
    - “No computer yet? Install Sigo on a computer and sign in with the same account.”
- footer
  - “Server · Official”
  - a “Use self-hosted server”

## Copy

### Template

- “Sigo”
- “Sign in to Sigo”
- “After signing in, you can see every computer on your account and open a terminal to keep working.”
- “Continue with GitHub”
- “Continue with Google”
- “Terminal content is end-to-end encrypted; the Relay and we cannot see it.”
- “No computer yet? Install Sigo on a computer and sign in with the same account.”
- “Server · Official”
- “Use self-hosted server”

### Script (default data and state-switched copy)

The script has no copy.
