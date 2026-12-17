<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Inbox · Workspace items (DeskInboxWorkspaceItems)

- Source: [DeskInboxWorkspaceItems.dc.html](../DeskInboxWorkspaceItems.dc.html)
- Source hash: `sha256:a81bca21b26b508e`
- Page title: Sigo Workbench · Inbox Workspace items
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | needsYou / overQuota / done | "needsYou" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=needsYou / overQuota / done | desktop | implemented | 0 |
| state=needsYou / overQuota / done | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskInboxWorkspaceItems` into `docs/design/export/DeskInboxWorkspaceItems/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=needsYou | dark | `DeskInboxWorkspaceItems/state-needsYou.dark.png` |
| state=needsYou | light | `DeskInboxWorkspaceItems/state-needsYou.light.png` |
| state=overQuota | dark | `DeskInboxWorkspaceItems/state-overQuota.dark.png` |
| state=overQuota | light | `DeskInboxWorkspaceItems/state-overQuota.light.png` |
| state=done | dark | `DeskInboxWorkspaceItems/state-done.dark.png` |
| state=done | light | `DeskInboxWorkspaceItems/state-done.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tile-`, `--fg-subtle`, `--fill-regular`, `--fill-selected`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-ground`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- aside
  - button aria-label=“Collapse sidebar” type=“button”
    - svg
  - button aria-label=“New terminal” type=“button” title=“New terminal”
    - svg
  - button aria-label=“Jump to terminal or Space” type=“button”
    - svg
    - “Search”
    - “⌘K”
  - nav aria-label=“Bots, Spaces and Inbox”
    - section aria-label=“Bots”
      - button aria-expanded=“false” type=“button” “Bots”
    - section aria-label=“Spaces”
      - button aria-expanded=“false” type=“button” “Spaces”
    - section aria-label=“Inbox”
      - button aria-expanded=“true” type=“button” “Inbox”
      - button type=“button” title=“Next needs you” “Next”
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.label}}”
          - button aria-expanded=“true” type=“button”
            - “{{g.label}}”
            - “{{g.count}}”
          - each `{{g.items}}` as `a`
            - article aria-label=“{{a.title}}”
              - a title=“{{a.title}}”
                - if `{{a.isWorkspace}}`
                  - span role=“img” aria-label=“{{a.workspace}}” “{{a.letter}}”
                - if `{{a.isAgent}}`
                  - span role=“img” aria-label=“Claude”
                    - svg
                - “{{a.title}}”
                - if `{{a.hasMeta}}` “{{a.meta}}”
                - “{{a.time}}”
                - if `{{a.unread}}` “Unread”
                - if `{{a.hasTrail}}` “{{a.trail}}”
                - if `{{a.hasDot}}`
              - if `{{a.hasActions}}`
                - div role=“group” aria-label=“{{a.actionsLabel}}”
                  - if `{{a.hasRole}}`
                    - button aria-label=“Role: Member” type=“button”
                      - “Member”
                      - svg
                  - each `{{a.actions}}` as `b`
                    - button type=“button” “{{b.label}}”
  - button aria-label=“Workspaces” type=“button”
    - svg
  - button aria-label=“Settings” type=“button”
    - svg
- main
  - section aria-label=“Main area”

## Copy

### Template

- “Collapse sidebar”
- “New terminal”
- “Jump to terminal or Space”
- “Search”
- “⌘K”
- “Bots, Spaces and Inbox”
- “Bots”
- “Spaces”
- “Inbox”
- “Next needs you”
- “Next”
- “Claude”
- “Unread”
- “Role: Member”
- “Member”
- “Workspaces”
- “Settings”
- “Main area”

### Script (default data and state-switched copy)

- “Actions for”
- “SIGO-13 wrap-up”
- “P”
- “Payments”
- “Leen invited you to Payments”
- “Upgrade to join”
- “Decline”
- “Join”
- “D”
- “Design Crit”
- “Ken asked to join Design Crit”
- “Approve”
- “Ana wants you to own Design Crit”
- “Transfer”
- “Needs you”
- “Done”
- “Leen joined Design Crit”
- “Ken declined your request”
- “You were removed from Payments”
- “Audit terminal shortcuts”
