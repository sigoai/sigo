<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · Sidebar context menus (DeskSidebarMenus)

- Source: [DeskSidebarMenus.dc.html](../DeskSidebarMenus.dc.html)
- Source hash: `sha256:a5f886b80659e703`
- Page title: Component · Sidebar context menus
- Group: Shared components
- Preview size: 1440 × 800
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskSidebarMenus` into `docs/design/export/DeskSidebarMenus/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `DeskSidebarMenus/default.dark.png` |
| default | light | `DeskSidebarMenus/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-subtle`, `--fill-hover`, `--fill-strong`, `--font-sans`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--status-attention`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - section aria-label=“Computer row menu, this computer”
    - h2 “Computer row”
    - p “This computer · the menu opens where you click”
    - div role=“button” aria-expanded=“true”
      - svg
      - “MacBook Pro”
      - svg
    - a
      - svg
      - “sigo”
    - a
      - svg
      - “docs-site”
    - a
      - svg
      - “infra”
    - div role=“menu” aria-label=“MacBook Pro”
      - button role=“menuitem” type=“button”
        - svg
        - “New Space”
      - button role=“menuitem” type=“button”
        - svg
        - “Show only this computer”
      - button role=“menuitem” type=“button”
        - svg
        - “Collapse”
      - div role=“separator”
      - button role=“menuitem” type=“button”
        - svg
        - “Computer settings…”
  - section aria-label=“Computer row menu, another computer offline”
    - h2 “Computer row · offline”
    - p “Another computer · what it can't do stays, with the reason”
    - div role=“button” aria-expanded=“true”
      - svg
      - “vps-tokyo”
      - “Offline 12 min”
      - svg
    - a
      - svg
      - “api”
    - a
      - svg
      - “billing-worker”
    - div role=“menu” aria-label=“vps-tokyo”
      - button role=“menuitem” type=“button”
        - svg
        - “New Space”
        - “Offline”
      - button role=“menuitem” type=“button”
        - svg
        - “Show only this computer”
      - button role=“menuitem” type=“button”
        - svg
        - “Collapse”
      - div role=“separator”
      - button role=“menuitem” type=“button”
        - svg
        - “Show in My computers”
  - section aria-label=“Space row menu”
    - h2 “Space row”
    - p “Folder actions, then worktrees, then what the row leaves out”
    - div role=“button” aria-expanded=“true”
      - svg
      - “MacBook Pro”
      - svg
    - a title=“sigo · 3 commits behind remote”
      - svg
      - “sigo”
    - a
      - svg
      - “design/calm-light”
    - a
      - svg
      - “docs-site”
    - div role=“menu” aria-label=“sigo”
      - button role=“menuitem” type=“button”
        - svg
        - “Rename”
      - button role=“menuitem” type=“button”
        - svg
        - “Open in Finder”
      - button role=“menuitem” type=“button”
        - svg
        - “Copy path”
      - div role=“separator”
      - button role=“menuitem” type=“button”
        - svg
        - “New worktree…”
      - button role=“menuitem” type=“button”
        - svg
        - “Open worktree…”
      - div role=“separator”
      - p “main · 3 commits behind remote”
  - section aria-label=“Worktree row menu”
    - h2 “Worktree row”
    - p “The same folder actions; the footer gives the full branch”
    - a
      - svg
      - “sigo”
    - a title=“design/calm-light-sidebar-settings”
      - svg
      - “design/calm-light-sidebar-settings”
    - a
      - svg
      - “fix/login-redirect”
    - a
      - svg
      - “docs-site”
    - div role=“menu” aria-label=“design/calm-light-sidebar-settings”
      - button role=“menuitem” type=“button”
        - svg
        - “Rename”
      - button role=“menuitem” type=“button”
        - svg
        - “Open in Finder”
      - button role=“menuitem” type=“button”
        - svg
        - “Copy path”
      - div role=“separator”
      - p “Worktree of sigo on design/calm-light-sidebar-settings”
  - section aria-label=“Inbox row menu”
    - h2 “Inbox row”
    - p “Right-click and the ⋯ button open the same menu”
    - “Needs you”
    - a
      - “C”
      - “Fix the login redirect”
      - “⋯”
    - a
      - “X”
      - “Review the billing PR”
      - “4m”
    - “Working”
    - a
      - “C”
      - “Migrate the docs site”
      - “12m”
    - div role=“menu” aria-label=“Fix the login redirect”
      - button role=“menuitem” type=“button”
        - svg
        - “Pin”
      - button role=“menuitem” type=“button”
        - svg
        - “Mark as read”
      - button role=“menuitem” type=“button”
        - svg
        - “Remind in 1 hour”
      - div role=“separator”
      - button role=“menuitem” type=“button”
        - svg
        - “Mute”
        - “Push only”
  - section aria-label=“Bots header menu”
    - h2 “Section header”
    - p “Bots · the header menu holds the section's own actions”
    - “Bots”
    - a
      - “I”
      - “Iris”
      - “2”
    - a
      - “S”
      - “Sentry on-call”
    - a
      - “D”
      - “Dependency check”
    - div role=“menu” aria-label=“Bots”
      - button role=“menuitem” type=“button”
        - svg
        - “New Bot”
      - button role=“menuitem” type=“button”
        - svg
        - “Hide from sidebar”

## Copy

### Template

- “Computer row menu, this computer”
- “Computer row”
- “This computer · the menu opens where you click”
- “MacBook Pro”
- “sigo”
- “docs-site”
- “infra”
- “New Space”
- “Show only this computer”
- “Collapse”
- “Computer settings…”
- “Computer row menu, another computer offline”
- “Computer row · offline”
- “Another computer · what it can't do stays, with the reason”
- “vps-tokyo”
- “Offline 12 min”
- “api”
- “billing-worker”
- “Offline”
- “Show in My computers”
- “Space row menu”
- “Space row”
- “Folder actions, then worktrees, then what the row leaves out”
- “sigo · 3 commits behind remote”
- “design/calm-light”
- “Rename”
- “Open in Finder”
- “Copy path”
- “New worktree…”
- “Open worktree…”
- “main · 3 commits behind remote”
- “Worktree row menu”
- “Worktree row”
- “The same folder actions; the footer gives the full branch”
- “design/calm-light-sidebar-settings”
- “fix/login-redirect”
- “Worktree of sigo on design/calm-light-sidebar-settings”
- “Inbox row menu”
- “Inbox row”
- “Right-click and the ⋯ button open the same menu”
- “Needs you”
- “C”
- “Fix the login redirect”
- “⋯”
- “X”
- “Review the billing PR”
- “4m”
- “Working”
- “Migrate the docs site”
- “12m”
- “Pin”
- “Mark as read”
- “Remind in 1 hour”
- “Mute”
- “Push only”
- “Bots header menu”
- “Section header”
- “Bots · the header menu holds the section's own actions”
- “Bots”
- “I”
- “Iris”
- “2”
- “S”
- “Sentry on-call”
- “D”
- “Dependency check”
- “New Bot”
- “Hide from sidebar”

### Script (default data and state-switched copy)

The script has no copy.
