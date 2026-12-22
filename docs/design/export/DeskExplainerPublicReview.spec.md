<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer public review (DeskExplainerPublicReview)

- Source: [DeskExplainerPublicReview.dc.html](../DeskExplainerPublicReview.dc.html)
- Source hash: `sha256:0183609e1d79c1b5`
- Page title: Desktop / Web - Explainer public review
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | clean / named / secret / suspicious / update | "clean" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=clean / named / secret / suspicious / update | desktop | partial | 1 |
| view=clean / named / secret / suspicious / update | web | partial | 1 |

State screenshots (run `pnpm design:render DeskExplainerPublicReview` into `docs/design/export/DeskExplainerPublicReview/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=clean | dark | `DeskExplainerPublicReview/view-clean.dark.png` |
| view=clean | light | `DeskExplainerPublicReview/view-clean.light.png` |
| view=named | dark | `DeskExplainerPublicReview/view-named.dark.png` |
| view=named | light | `DeskExplainerPublicReview/view-named.light.png` |
| view=secret | dark | `DeskExplainerPublicReview/view-secret.dark.png` |
| view=secret | light | `DeskExplainerPublicReview/view-secret.light.png` |
| view=suspicious | dark | `DeskExplainerPublicReview/view-suspicious.dark.png` |
| view=suspicious | light | `DeskExplainerPublicReview/view-suspicious.light.png` |
| view=update | dark | `DeskExplainerPublicReview/view-update.dark.png` |
| view=update | light | `DeskExplainerPublicReview/view-update.light.png` |

## Shared components

- **DeskExplainerReader** (theme={{theme}}, view=private, share=true, audience={{audience}})
- **ExplainerPage** (theme={{theme}}, revised=true, diff={{diff}}, finding={{finding}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-ground`, `--surface-popover`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskExplainerReader**
- section role=“dialog” aria-modal=“true”
  - “What readers will see”
  - if `{{diff}}`
    - button type=“button”
      - svg
      - “Changes since v3”
  - div role=“tablist” aria-label=“Preview size”
    - button role=“tab” aria-selected=“true” type=“button” “Desktop”
    - button role=“tab” aria-selected=“false” type=“button” “Phone”
  - div role=“document” aria-label=“Public preview”
    - component **ExplainerPage**
    - footer
      - “Made with Sigo”
      - if `{{named}}` “· By Leen”
      - “· Dec 15, 2026”
      - “Content is not verified by Sigo”
      - “· Report”
  - h2 “{{title}}”
  - p
    - svg
    - “Anyone with the link can read this page and forward it. They keep seeing v5 until you review a newer version.”
  - if `{{changes}}`
    - “2 changes since v3”
    - each `{{changes}}` as `c`
      - “{{c.sign}}”
      - “{{c.text}}”
  - if `{{clean}}`
    - svg
    - “No secrets found by automatic check”
    - “It cannot tell whether something is a business secret.”
  - if `{{found}}`
    - “1”
    - “{{found.title}}”
    - “{{found.text}}”
    - “{{found.value}}”
    - button type=“button” “Ask agent to remove”
    - button type=“button” “Show on page”
  - “Show my name”
  - “{{nameHint}}”
  - button role=“switch” aria-label=“Show my name” aria-checked=“{{nameOn}}” type=“button”
  - if `{{blocked}}`
    - p “Remove the access token to continue.”
  - button type=“button” “Not now”
  - button type=“button” “Make v5 public”
- if `{{found}}` “1”

## Copy

### Template

- “What readers will see”
- “Changes since v3”
- “Preview size”
- “Desktop”
- “Phone”
- “Public preview”
- “Made with Sigo”
- “· By Leen”
- “· Dec 15, 2026”
- “Content is not verified by Sigo”
- “· Report”
- “Anyone with the link can read this page and forward it. They keep seeing v5 until you review a newer version.”
- “2 changes since v3”
- “No secrets found by automatic check”
- “It cannot tell whether something is a business secret.”
- “1”
- “Ask agent to remove”
- “Show on page”
- “Show my name”
- “Remove the access token to continue.”
- “Not now”
- “Make v5 public”

### Script (default data and state-switched copy)

- “Access token”
- “In the code sample under “In the code”. Anyone who reads it could use it.”
- “rly_live_••••••••4f2a”
- “xs-btn primary”
- “ev-num note”
- “Internal host name”
- “In the code sample under “In the code”. Keep it if readers may know it.”
- “Payments, public v3”
- “Payments”
- “Update the public page”
- “Make this page public”
- “Readers see “By Leen””
- “Readers see no author”
- “ev-num ev-pin”
- “ev-num ok”
- “What happens to your Mac when you take control from a phone”
- ““Taking control always resizes the terminal.””
