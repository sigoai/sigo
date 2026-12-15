<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer public link (DeskExplainerPublicLink)

- Source: [DeskExplainerPublicLink.dc.html](../DeskExplainerPublicLink.dc.html)
- Source hash: `sha256:509070490e2ddd6a`
- Page title: Desktop / Web - Manage an Explainer public link
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | never-enabled / on / behind / turn-off / off / reset / reset-done / taken-down / inbox-request / inbox-update | "never-enabled" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=never-enabled / on / behind / turn-off / off / reset / reset-done / taken-down / inbox-request / inbox-update | desktop | not-started | 0 |
| view=never-enabled / on / behind / turn-off / off / reset / reset-done / taken-down / inbox-request / inbox-update | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskExplainerPublicLink` into `docs/design/export/DeskExplainerPublicLink/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=never-enabled | dark | `DeskExplainerPublicLink/view-never-enabled.dark.png` |
| view=never-enabled | light | `DeskExplainerPublicLink/view-never-enabled.light.png` |
| view=on | dark | `DeskExplainerPublicLink/view-on.dark.png` |
| view=on | light | `DeskExplainerPublicLink/view-on.light.png` |
| view=behind | dark | `DeskExplainerPublicLink/view-behind.dark.png` |
| view=behind | light | `DeskExplainerPublicLink/view-behind.light.png` |
| view=turn-off | dark | `DeskExplainerPublicLink/view-turn-off.dark.png` |
| view=turn-off | light | `DeskExplainerPublicLink/view-turn-off.light.png` |
| view=off | dark | `DeskExplainerPublicLink/view-off.dark.png` |
| view=off | light | `DeskExplainerPublicLink/view-off.light.png` |
| view=reset | dark | `DeskExplainerPublicLink/view-reset.dark.png` |
| view=reset | light | `DeskExplainerPublicLink/view-reset.light.png` |
| view=reset-done | dark | `DeskExplainerPublicLink/view-reset-done.dark.png` |
| view=reset-done | light | `DeskExplainerPublicLink/view-reset-done.light.png` |
| view=taken-down | dark | `DeskExplainerPublicLink/view-taken-down.dark.png` |
| view=taken-down | light | `DeskExplainerPublicLink/view-taken-down.light.png` |
| view=inbox-request | dark | `DeskExplainerPublicLink/view-inbox-request.dark.png` |
| view=inbox-request | light | `DeskExplainerPublicLink/view-inbox-request.light.png` |
| view=inbox-update | dark | `DeskExplainerPublicLink/view-inbox-update.dark.png` |
| view=inbox-update | light | `DeskExplainerPublicLink/view-inbox-update.light.png` |

## Shared components

- **DeskExplainerReader** (theme={{theme}}, view={{readerView}})
- **DeskShell** (theme={{theme}}, explainer-entry=available, inbox={{inboxFixture}})

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fill-regular`, `--fill-scrim`, `--font-mono`, `--font-sans`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-modal`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{sharePanel}}`
  - component **DeskExplainerReader**
  - section aria-label=“Share”
    - header
      - h2 “Share”
    - section aria-label=“Workspace sharing”
      - h3 “Workspace”
      - “Payments”
      - p “Members and Guests can read and comment.”
      - button type=“button” “Stop sharing”
    - section aria-label=“Public link”
      - h3 “Public link”
      - span role=“status” “{{status}}”
      - p “{{summary}}”
      - if `{{isOn}}`
        - “{{url}}”
        - button type=“button” “Copy link”
        - if `{{behind}}`
          - a → DeskExplainerPublicReview “Update to v5”
        - button type=“button” “Reset link”
        - button type=“button” “Turn off”
      - if `{{canEnable}}`
        - a → DeskExplainerPublicReview “{{enable}}”
- if `{{inbox}}`
  - component **DeskShell**
  - main
    - h1 “Inbox”
    - section aria-label=“Needs you”
      - h2 “Needs you”
      - article aria-label=“Public Explainer approval request”
        - header
          - h3 “{{requestTitle}}”
          - p “How retry works / Claude on MacBook Pro”
        - p “{{requestCopy}}”
        - a “{{reviewAction}}”
        - button type=“button” “Decline”
- if `{{confirm}}`
  - section role=“alertdialog” aria-modal=“true”
    - h2 “{{confirmTitle}}”
    - p “{{confirmCopy}}”
    - button type=“button” “Cancel”
    - button type=“button” “{{confirmAction}}”

## Copy

### Template

- “Share”
- “Workspace sharing”
- “Workspace”
- “Payments”
- “Members and Guests can read and comment.”
- “Stop sharing”
- “Public link”
- “Copy link”
- “Update to v5”
- “Reset link”
- “Turn off”
- “Inbox”
- “Needs you”
- “Public Explainer approval request”
- “How retry works / Claude on MacBook Pro”
- “Decline”
- “Cancel”

### Script (default data and state-switched copy)

- “Update public link to v5?”
- “Make v3 public?”
- “The agent asked to replace public v3 with v5. Review the changes before approving.”
- “The agent asked to make this version public. Review it before approving.”
- “Removed”
- “Off”
- “On / v3”
- “Publish a version that anyone with the link can read.”
- “The existing address is turned off.”
- “Sigo removed public v3 after a review. The public address is turned off.”
- “Visitors see v3. The latest version is v5.”
- “New address created. The old address is turned off. Visitors still see v3.”
- “Anyone with the link can read and forward v3.”
- “Turn on again”
- “Turn on public link”
- “pages.sigo.sh/e/Y3f8qk2t7m”
- “pages.sigo.sh/e/p8qM4aE2xn”
- “How retry works.”
- “Review v5”
- “Review v3”
- “Reset public link?”
- “Turn off public link?”
- “The old address will stop working. The new address will still show v3.”
- “Everyone with the public link will lose access immediately. Members and Guests in Payments can still read it.”
- “Reset link”
- “Turn off public link”
