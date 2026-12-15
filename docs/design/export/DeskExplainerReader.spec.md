<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer reader (DeskExplainerReader)

- Source: [DeskExplainerReader.dc.html](../DeskExplainerReader.dc.html)
- Source hash: `sha256:f3ec3c2bda5492f8`
- Page title: Desktop / Web - Explainer reader and terminal
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | private / workspace / public / public-behind / no-sources / source-match / search-match / deferred / peek / pane / updated / undo / history / earlier-version / delete-menu / delete-confirm / deleted / restored / loading / offline-cached / offline-uncached / error | "private" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=private / workspace / public / public-behind / no-sources / source-match / search-match / deferred / peek / pane / updated / undo / history / earlier-version / delete-menu / delete-confirm / deleted / restored / loading / offline-cached / offline-uncached / error | desktop | not-started | 0 |
| view=private / workspace / public / public-behind / no-sources / source-match / search-match / deferred / peek / pane / updated / undo / history / earlier-version / delete-menu / delete-confirm / deleted / restored / loading / offline-cached / offline-uncached / error | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskExplainerReader` into `docs/design/export/DeskExplainerReader/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=private | dark | `DeskExplainerReader/view-private.dark.png` |
| view=private | light | `DeskExplainerReader/view-private.light.png` |
| view=workspace | dark | `DeskExplainerReader/view-workspace.dark.png` |
| view=workspace | light | `DeskExplainerReader/view-workspace.light.png` |
| view=public | dark | `DeskExplainerReader/view-public.dark.png` |
| view=public | light | `DeskExplainerReader/view-public.light.png` |
| view=public-behind | dark | `DeskExplainerReader/view-public-behind.dark.png` |
| view=public-behind | light | `DeskExplainerReader/view-public-behind.light.png` |
| view=no-sources | dark | `DeskExplainerReader/view-no-sources.dark.png` |
| view=no-sources | light | `DeskExplainerReader/view-no-sources.light.png` |
| view=source-match | dark | `DeskExplainerReader/view-source-match.dark.png` |
| view=source-match | light | `DeskExplainerReader/view-source-match.light.png` |
| view=search-match | dark | `DeskExplainerReader/view-search-match.dark.png` |
| view=search-match | light | `DeskExplainerReader/view-search-match.light.png` |
| view=deferred | dark | `DeskExplainerReader/view-deferred.dark.png` |
| view=deferred | light | `DeskExplainerReader/view-deferred.light.png` |
| view=peek | dark | `DeskExplainerReader/view-peek.dark.png` |
| view=peek | light | `DeskExplainerReader/view-peek.light.png` |
| view=pane | dark | `DeskExplainerReader/view-pane.dark.png` |
| view=pane | light | `DeskExplainerReader/view-pane.light.png` |
| view=updated | dark | `DeskExplainerReader/view-updated.dark.png` |
| view=updated | light | `DeskExplainerReader/view-updated.light.png` |
| view=undo | dark | `DeskExplainerReader/view-undo.dark.png` |
| view=undo | light | `DeskExplainerReader/view-undo.light.png` |
| view=history | dark | `DeskExplainerReader/view-history.dark.png` |
| view=history | light | `DeskExplainerReader/view-history.light.png` |
| view=earlier-version | dark | `DeskExplainerReader/view-earlier-version.dark.png` |
| view=earlier-version | light | `DeskExplainerReader/view-earlier-version.light.png` |
| view=delete-menu | dark | `DeskExplainerReader/view-delete-menu.dark.png` |
| view=delete-menu | light | `DeskExplainerReader/view-delete-menu.light.png` |
| view=delete-confirm | dark | `DeskExplainerReader/view-delete-confirm.dark.png` |
| view=delete-confirm | light | `DeskExplainerReader/view-delete-confirm.light.png` |
| view=deleted | dark | `DeskExplainerReader/view-deleted.dark.png` |
| view=deleted | light | `DeskExplainerReader/view-deleted.light.png` |
| view=restored | dark | `DeskExplainerReader/view-restored.dark.png` |
| view=restored | light | `DeskExplainerReader/view-restored.light.png` |
| view=loading | dark | `DeskExplainerReader/view-loading.dark.png` |
| view=loading | light | `DeskExplainerReader/view-loading.light.png` |
| view=offline-cached | dark | `DeskExplainerReader/view-offline-cached.dark.png` |
| view=offline-cached | light | `DeskExplainerReader/view-offline-cached.light.png` |
| view=offline-uncached | dark | `DeskExplainerReader/view-offline-uncached.dark.png` |
| view=offline-uncached | light | `DeskExplainerReader/view-offline-uncached.light.png` |
| view=error | dark | `DeskExplainerReader/view-error.dark.png` |
| view=error | light | `DeskExplainerReader/view-error.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, explainer-entry={{entry}}, panes={{panes}}, grid={{grid}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fill-regular`, `--fill-scrim`, `--font-mono`, `--font-sans`, `--line-hair`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--surface-canvas`, `--surface-card`, `--surface-ground`, `--surface-modal`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{standalone}}`
- if `{{terminal}}`
  - a → DeskExplainerReader “Open How retry works”
- if `{{showReader}}`
  - section role=“{{readerRole}}” aria-label=“Explainer reader”
    - header
      - h1 “How retry works”
      - if `{{showBarActions}}`
        - button aria-label=“Version history, {{version}}” aria-expanded=“{{historyExpanded}}” type=“button” “{{version}}”
        - “{{audience}}”
        - if `{{workspaceAndPublic}}` “Public: v3”
        - if `{{canUpdatePublic}}`
          - button type=“button” “Update to v5”
        - if `{{canShare}}`
          - button type=“button” “Share”
        - if `{{canPin}}`
          - button type=“button” “Open as pane”
        - if `{{showMore}}`
          - button aria-label=“More actions” aria-expanded=“{{menuExpanded}}” type=“button” “...”
        - if `{{showClose}}`
          - button aria-label=“{{closeLabel}}” type=“button”
            - svg
    - if `{{sourceText}}`
      - “{{sourceText}}”
      - if `{{showDifferences}}`
        - button type=“button” “View differences”
    - if `{{notice}}`
      - div role=“status”
        - “{{notice}}”
        - if `{{updated}}`
          - button type=“button” “Undo view”
    - if `{{showContent}}`
      - article aria-label=“Explainer content”
        - “{{versionDate}}”
        - if `{{showIntroduction}}`
          - h2
            - “How”
            - mark “retry”
            - “works”
          - p “A request can time out after the server has already accepted it. A retry uses the same request ID so the server can return the original result without applying the work twice.”
          - figure aria-label=“A timed-out request retries with the same ID”
            - “Send request”
            - “>”
            - “Wait for response”
            - “>”
            - “Retry with the same ID”
        - h3 “When to stop”
        - p “{{stopText}}”
    - if `{{busy}}`
      - div role=“status”
        - p “Loading Explainer”
    - if `{{messageTitle}}`
      - section role=“status”
        - h2 “{{messageTitle}}”
        - p “{{message}}”
        - if `{{retry}}`
          - button type=“button” “Retry”
        - if `{{restore}}`
          - button type=“button” “Restore Explainer”
    - if `{{history}}`
      - section aria-label=“Version history”
        - h2 “Version history”
        - ul
          - li
            - “v5”
            - “Dec 15, 10:42 AM”
            - p “Follow-up: When should we give up?”
            - “Current”
          - li
            - “v4”
            - “Dec 12, 2:10 PM”
            - p “Follow-up: Can the request run twice?”
            - button aria-label=“Open version 4” type=“button” “Open”
          - li
            - “v3”
            - “Dec 10, 9:15 AM”
            - p “Initial version”
            - button aria-label=“Open version 3” type=“button” “Open”
    - if `{{olderVersion}}`
      - div role=“menu” aria-label=“Version actions”
        - button role=“menuitem” type=“button” “Restore this version”
    - if `{{menu}}`
      - div role=“menu” aria-label=“Explainer actions”
        - button role=“menuitem” type=“button” “Delete Explainer...”
- if `{{deleteConfirm}}`
  - section role=“alertdialog” aria-modal=“true”
    - h2 “Delete this Explainer?”
    - p “You can restore this Explainer for 30 days. Deleting it turns off its public link.”
    - button type=“button” “Cancel”
    - button type=“button” “Delete Explainer”

## Copy

### Template

- “Open How retry works”
- “Explainer reader”
- “How retry works”
- “Version history, {{version}}”
- “Public: v3”
- “Update to v5”
- “Share”
- “Open as pane”
- “More actions”
- “...”
- “View differences”
- “Undo view”
- “Explainer content”
- “How”
- “retry”
- “works”
- “A request can time out after the server has already accepted it. A retry uses the same request ID so the server can return the original result without applying the work twice.”
- “A timed-out request retries with the same ID”
- “Send request”
- “>”
- “Wait for response”
- “Retry with the same ID”
- “When to stop”
- “Loading Explainer”
- “Retry”
- “Restore Explainer”
- “Version history”
- “v5”
- “Dec 15, 10:42 AM”
- “Follow-up: When should we give up?”
- “Current”
- “v4”
- “Dec 12, 2:10 PM”
- “Follow-up: Can the request run twice?”
- “Open version 4”
- “Open”
- “v3”
- “Dec 10, 9:15 AM”
- “Initial version”
- “Open version 3”
- “Version actions”
- “Restore this version”
- “Explainer actions”
- “Delete Explainer...”
- “Delete this Explainer?”
- “You can restore this Explainer for 30 days. Deleting it turns off its public link.”
- “Cancel”
- “Delete Explainer”

### Script (default data and state-switched copy)

- “Explain retry behavior”
- “claude / sigo”
- “> Explain how retries work.”
- “Published an Explainer (v3).”
- “Explainer deleted”
- “You can restore it until Jan 14. Its public link is off.”
- “Explainer unavailable offline”
- “Connect to the internet to open this version.”
- “Could not load this Explainer”
- “Try opening this version again.”
- “No changes in the 12 listed files”
- “minmax(0, 1fr) minmax(0, 1fr)”
- “minmax(0, 1fr)”
- “Retry until the request budget runs out.”
- “Each attempt uses the remaining request budget. Stop once that budget runs out or once the server returns a permanent error.”
- “Public: v3”
- “Payments”
- “Only you”
- “Dec 10, 2026”
- “Dec 12, 2026”
- “Dec 15, 2026”
- “/ Compared Dec 15 at 9:35 AM”
- “Close Peek”
- “Close pane”
- “Escape”
- “Updated to v4”
- “Viewing v3”
- “Offline / Saved on this device”
- “Explainer restored. Its public link is off.”
