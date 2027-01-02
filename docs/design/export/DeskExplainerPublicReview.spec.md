<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer public review (DeskExplainerPublicReview)

- Source: [DeskExplainerPublicReview.dc.html](../DeskExplainerPublicReview.dc.html)
- Source hash: `sha256:51170eb8c3864ae4`
- Page title: Desktop · Make an Explainer public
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

- **DeskExplainerReader** (theme={{theme}}, view=private, audience={{audience}})
- **ExplainerPage** (theme={{theme}}, revised=true, diff={{diff}}, finding={{finding}})

## Token

`--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskExplainerReader**
- section role=“dialog” aria-modal=“true”
  - div role=“document” aria-label=“The page as readers get it”
    - component **ExplainerPage**
    - footer
      - “Made with Sigo”
      - “{{byline}}”
      - “Sigo does not check what pages say”
      - “Report”
  - h2 “{{title}}”
  - p “{{body}}”
  - if `{{changes}}`
    - h3 “New since v3”
    - each `{{changes}}` as `c`
      - p “{{c}}”
  - if `{{found}}`
    - “1”
    - h3 “{{found.title}}”
    - p “{{found.text}}”
    - “{{found.value}}”
    - button type=“button” “Have it removed”
    - button type=“button” “Show on the page”
  - if `{{clean}}`
    - h3 “Read it once more”
    - p “Sigo found no passwords or keys. Only you can tell whether something is private to your team.”
  - label “Show my name”
  - button role=“switch” aria-checked=“{{nameOn}}” type=“button”
  - button type=“button” “Cancel”
  - button type=“button”
    - “{{action}}”
    - kbd “⌘⏎”
- if `{{found}}` “1”

## Copy

### Template

- “The page as readers get it”
- “Made with Sigo”
- “Sigo does not check what pages say”
- “Report”
- “New since v3”
- “1”
- “Have it removed”
- “Show on the page”
- “Read it once more”
- “Sigo found no passwords or keys. Only you can tell whether something is private to your team.”
- “Show my name”
- “Cancel”
- “⌘⏎”

### Script (default data and state-switched copy)

- “ev-num bad”
- “There is a key on this page”
- “It is under “In the code”. Anyone who reads the page could use it, so it has to go first.”
- “rly_live_••••••••4f2a”
- “xs-btn main”
- “The name of an internal computer”
- “It is under “In the code”. Keep it if readers may know it.”
- “xs-btn soft”
- “Payments, public”
- “Payments”
- “Update the public page?”
- “Make this page public?”
- “Update page”
- “Make public”
- “xs-btn big main”
- “Everyone with the link can read it and pass it on. New versions stay with you until you update it here.”
- “By zio-314,”
- “Dec 23, 2026”
- “Added: what happens to your Mac when you take control from a phone”
- “Removed: “Taking control always resizes the terminal.””
