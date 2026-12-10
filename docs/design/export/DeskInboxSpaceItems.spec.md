<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Inbox · Space items (DeskInboxSpaceItems)

- Source: [DeskInboxSpaceItems.dc.html](../DeskInboxSpaceItems.dc.html)
- Source hash: `sha256:323758193523937f`
- Page title: Sigo Workbench · Inbox Space items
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

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| state=needsYou / overQuota / done | desktop | not-started | 0 |
| state=needsYou / overQuota / done | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskInboxSpaceItems` into `docs/design/export/DeskInboxSpaceItems/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=needsYou | dark | `DeskInboxSpaceItems/state-needsYou.dark.png` |
| state=needsYou | light | `DeskInboxSpaceItems/state-needsYou.light.png` |
| state=overQuota | dark | `DeskInboxSpaceItems/state-overQuota.dark.png` |
| state=overQuota | light | `DeskInboxSpaceItems/state-overQuota.light.png` |
| state=done | dark | `DeskInboxSpaceItems/state-done.dark.png` |
| state=done | light | `DeskInboxSpaceItems/state-done.light.png` |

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
  - button aria-label=“Jump to terminal or Project” type=“button”
    - svg
    - “Search”
    - “⌘K”
  - nav aria-label=“Bots, Projects and Inbox”
    - section aria-label=“Bots”
      - button aria-expanded=“false” type=“button” “Bots”
    - section aria-label=“Projects”
      - button aria-expanded=“false” type=“button” “Projects”
    - section aria-label=“Inbox”
      - button aria-expanded=“true” type=“button” “Inbox”
      - kbd title=“Next needs you” “⌘J”
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.label}}”
          - button aria-expanded=“true” type=“button”
            - “{{g.label}}”
            - “{{g.count}}”
          - each `{{g.items}}` as `a`
            - article aria-label=“{{a.title}}”
              - a title=“{{a.title}}”
                - if `{{a.isSpace}}`
                  - span role=“img” aria-label=“{{a.space}}” “{{a.letter}}”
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
  - button aria-label=“Spaces” type=“button”
    - svg
  - button aria-label=“Settings” type=“button”
    - svg
- main
  - section aria-label=“Main area”

## Copy

### Template

- “Collapse sidebar”
- “New terminal”
- “Jump to terminal or Project”
- “Search”
- “⌘K”
- “Bots, Projects and Inbox”
- “Bots”
- “Projects”
- “Inbox”
- “Next needs you”
- “⌘J”
- “Claude”
- “Unread”
- “Role: Member”
- “Member”
- “Spaces”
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
