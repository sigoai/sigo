<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer public review (DeskExplainerPublicReview)

- Source: [DeskExplainerPublicReview.dc.html](../DeskExplainerPublicReview.dc.html)
- Source hash: `sha256:5720ae366b65ceb5`
- Page title: Desktop / Web - Review a public Explainer version
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | clean / secret / suspicious / named / update-diff | "clean" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=clean / secret / suspicious / named / update-diff | desktop | not-started | 0 |
| view=clean / secret / suspicious / named / update-diff | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskExplainerPublicReview` into `docs/design/export/DeskExplainerPublicReview/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=clean | dark | `DeskExplainerPublicReview/view-clean.dark.png` |
| view=clean | light | `DeskExplainerPublicReview/view-clean.light.png` |
| view=secret | dark | `DeskExplainerPublicReview/view-secret.dark.png` |
| view=secret | light | `DeskExplainerPublicReview/view-secret.light.png` |
| view=suspicious | dark | `DeskExplainerPublicReview/view-suspicious.dark.png` |
| view=suspicious | light | `DeskExplainerPublicReview/view-suspicious.light.png` |
| view=named | dark | `DeskExplainerPublicReview/view-named.dark.png` |
| view=named | light | `DeskExplainerPublicReview/view-named.light.png` |
| view=update-diff | dark | `DeskExplainerPublicReview/view-update-diff.dark.png` |
| view=update-diff | light | `DeskExplainerPublicReview/view-update-diff.light.png` |

## Shared components

- **DeskExplainerReader** (theme={{theme}}, view={{sourceView}})
- **WebExplainerPublic** (theme={{theme}}, preview=true, diff={{diff}}, show-name={{named}}, version={{version}})

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-regular`, `--fill-scrim`, `--font-mono`, `--font-sans`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--status-active`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskExplainerReader**
- section role=“dialog” aria-modal=“true”
  - header
    - h1 “{{title}}”
    - p “How retry works”
    - button aria-label=“Close public review” type=“button” “Close”
  - section aria-label=“Public preview”
    - header
      - h2 “Public preview”
      - p “{{previewNote}}”
    - component **WebExplainerPublic**
  - aside aria-label=“Public publishing settings”
    - section aria-label=“Automatic check”
      - h2 “Automatic check”
      - div role=“status”
        - svg
        - “{{result}}”
      - p “{{guidance}}”
      - if `{{hasFindings}}`
        - ul aria-label=“Check findings”
          - each `{{findings}}` as `finding`
            - li
              - “{{finding.kind}}”
              - code “{{finding.example}}”
              - “{{finding.location}}”
      - if `{{blocked}}`
        - button type=“button” “Ask agent to remove”
    - section aria-label=“Name on public page”
      - if `{{named}}`
        - label
          - input type=“checkbox”
          - “Show my name”
      - if `{{anonymous}}`
        - label
          - input type=“checkbox”
          - “Show my name”
      - p “Show Taylor Kim on the public page.”
  - footer
    - p “Anyone with the link can read and forward this”
    - button type=“button” “Cancel”
    - if `{{blocked}}`
      - button type=“button” “Make v3 public”
    - if `{{canPublish}}`
      - button type=“button” “{{approve}}”

## Copy

### Template

- “How retry works”
- “Close public review”
- “Close”
- “Public preview”
- “Public publishing settings”
- “Automatic check”
- “Check findings”
- “Ask agent to remove”
- “Name on public page”
- “Show my name”
- “Show Taylor Kim on the public page.”
- “Anyone with the link can read and forward this”
- “Cancel”
- “Make v3 public”

### Script (default data and state-switched copy)

- “Access token”
- “[redacted]”
- “Inline script”
- “Internal host name”
- “HTML comment”
- “Email address”
- “team@example.org”
- “Hidden text”
- “Local path”
- “/Users/example/sigo”
- “Script text”
- “Personal name”
- “Taylor Kim”
- “Expanded example”
- “Review v5 for the public link”
- “Review v3 before making it public”
- “Changes from v3 to v5 / Collapsed content expanded”
- “Collapsed content expanded for review”
- “Make v5 public”
- “Make v3 public”
- “M8 4.5v4m0 2.5h.01”
- “m4.8 8 2.1 2.1 4.3-4.3”
- “This version contains a secret”
- “Check these findings”
- “No secrets found by automatic check”
- “Remove the secret and review a new version before publishing.”
- “Review these items before deciding whether to publish. The check includes scripts, comments and hidden text.”
- “The check includes scripts, comments and hidden text. Review the preview before publishing.”
