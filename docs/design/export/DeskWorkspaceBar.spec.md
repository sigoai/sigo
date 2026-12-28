<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DeskWorkspaceBar Workspace top bar (DeskWorkspaceBar)

- Source: [DeskWorkspaceBar.dc.html](../DeskWorkspaceBar.dc.html)
- Source hash: `sha256:a0d97122b86cba92`
- Page title: Component · Workspace top bar
- Group: Shared components
- Preview size: 1440 × 360
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `width` | enum | wide / narrow | "wide" |
| `tab` | enum | tasks / projects / documents / designs | "tasks" |
| `menu` | enum | closed / workspaces / recentlyDeleted / members | "closed" |
| `workspace` | enum | payments / design-crit | "payments" |
| `primary` | boolean | true / false | true |
| `offline` | boolean | true / false | false |
| `pending` | boolean | true / false | false |
| `guest` | boolean | true / false | false |
| `sync` | enum | fine / update-required / update-downloading / update-ready / server-behind | "fine" |
| `explainerTab` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| tab=tasks / projects / documents / designs, menu=closed / workspaces / recentlyDeleted / members, workspace=payments, primary=true / false, platform=desktop, offline=false, pending=false, guest=false | desktop | partial | 0 |
| tab=tasks / projects / documents / designs, menu=closed / workspaces / recentlyDeleted / members, workspace=payments, primary=true / false, platform=web, offline=false, pending=false, guest=false | web | partial | 0 |
| tab=tasks, menu=closed, workspace=payments, primary=true / false, offline=true / false, pending=false, guest=true / false, platform=desktop | desktop | partial | 1 |
| tab=tasks, menu=closed, workspace=payments, primary=true / false, offline=true / false, pending=false, guest=true / false, platform=web | web | partial | 1 |
| tab=projects, menu=closed, workspace=payments, primary=true / false, platform=desktop, offline=true / false, pending=false, guest=true / false | desktop | partial | 1 |
| tab=projects, menu=closed, workspace=payments, primary=true / false, platform=web, offline=true / false, pending=false, guest=true / false | web | partial | 1 |
| tab=tasks / projects / documents / designs, menu=closed, workspace=payments, primary=true / false, offline=false, pending=true, guest=true / false, platform=desktop | desktop | partial | 1 |
| tab=tasks / projects / documents / designs, menu=closed, workspace=payments, primary=true / false, offline=false, pending=true, guest=true / false, platform=web | web | partial | 1 |
| tab=tasks / projects / documents / designs, menu=closed / workspaces, workspace=design-crit, primary=true / false, platform=desktop, offline=false, pending=false, guest=false, width=wide | desktop | not-started | 0 |
| tab=tasks / projects / documents / designs, menu=closed / workspaces, workspace=design-crit, primary=true / false, platform=web, offline=false, pending=false, guest=false | web | not-started | 0 |
| tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false, width=narrow, platform=desktop | desktop | not-started | 0 |
| tab=tasks, menu=closed, workspace=payments, sync=fine / update-required / update-downloading / update-ready / server-behind, platform=desktop | desktop | implemented | 0 |
| tab=tasks, menu=closed, workspace=payments, sync=fine / update-required / server-behind, platform=web | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceBar` into `docs/design/export/DeskWorkspaceBar/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=workspaces, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=workspaces, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=members, workspace=payments, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-payments__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=members, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-false__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.light.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.light.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-true.light.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__pending-true__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-true.light.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, pending=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__pending-true__guest-false.light.png` |
| platform=desktop, width=wide, tab=tasks, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-tasks__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=tasks, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-tasks__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=tasks, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-tasks__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=tasks, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-tasks__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=tasks, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-tasks__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=tasks, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-tasks__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=tasks, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-tasks__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=tasks, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-tasks__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=projects, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-projects__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=projects, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-projects__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=projects, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-projects__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=projects, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-projects__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=projects, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-projects__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=projects, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-projects__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=projects, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-projects__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=projects, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-projects__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=documents, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-documents__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=documents, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-documents__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=documents, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-documents__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=documents, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-documents__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=documents, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-documents__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=documents, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-documents__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=documents, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-documents__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=documents, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-documents__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=designs, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-designs__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=designs, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-designs__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=designs, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-designs__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=designs, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-designs__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=designs, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-designs__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=designs, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-designs__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=wide, tab=designs, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-wide__tab-designs__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=wide, tab=designs, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-wide__tab-designs__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=projects, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=documents, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=workspaces, workspace=design-crit, primary=true, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-design-crit__primary-true__offline-false__pending-false__guest-false.light.png` |
| platform=web, tab=designs, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=workspaces, workspace=design-crit, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-design-crit__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, width=narrow, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__width-narrow__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.dark.png` |
| platform=desktop, width=narrow, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, pending=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__width-narrow__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__pending-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=fine | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-fine.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=fine | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-fine.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=update-required | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-update-required.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=update-required | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-update-required.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=update-downloading | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-update-downloading.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=update-downloading | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-update-downloading.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=update-ready | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-update-ready.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=update-ready | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-update-ready.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=server-behind | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-server-behind.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, sync=server-behind | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__sync-server-behind.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, sync=fine | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__sync-fine.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, sync=fine | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__sync-fine.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, sync=update-required | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__sync-update-required.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, sync=update-required | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__sync-update-required.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, sync=server-behind | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__sync-server-behind.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, sync=server-behind | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__sync-server-behind.light.png` |

## Shared components

Does not reference shared components.

## Token

`--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-tile`, `--surface-pane`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - button aria-label=“{{switcherLabel}}” aria-expanded=“{{switcherExpanded}}” type=“button”
    - “{{workspaceInitial}}”
    - “{{workspaceName}}”
    - svg
  - if `{{pageName}}`
    - “/”
    - if `{{pageMenu}}`
      - button aria-label=“{{pageMenu}}” aria-expanded=“false” type=“button”
        - “{{pageName}}”
        - svg
    - if `{{pageTitle}}`
      - h1 “{{pageTitle}}”
  - if `{{isOffline}}`
    - span role=“status”
      - svg
      - “Offline. 3 changes will be sent later”
  - if `{{isPending}}`
    - span role=“status”
      - svg
      - “Sending 3 changes…”
  - if `{{sync}}`
    - span role=“status”
      - svg
      - “{{sync.label}}”
    - if `{{sync.button}}`
      - button type=“button” “{{sync.button}}”
  - button aria-label=“{{membersLabel}}” aria-expanded=“{{membersExpanded}}” type=“button”
    - each `{{faces}}` as `m` “{{m.letter}}”
    - “{{memberCount}}”
  - if `{{showPrimary}}`
    - button aria-label=“{{primaryName}}” type=“button”
      - svg
      - “{{primaryLabel}}”
- if `{{switcherOpen}}`
  - div role=“menu” aria-label=“Workspaces”
    - each `{{workspaceMenu}}` as `b`
      - button role=“menuitemradio” aria-label=“{{b.label}}” aria-checked=“{{b.checked}}” type=“button”
        - “{{b.name}}”
        - if `{{b.own}}`
          - svg
        - “{{b.key}}”
        - if `{{b.isChecked}}`
          - svg
    - button role=“menuitemradio” aria-checked=“false” type=“button”
      - svg
      - “All Workspaces”
    - if `{{showDeleted}}`
      - div role=“separator”
      - div role=“group”
        - “Recently deleted”
        - each `{{deletedMenu}}` as `d`
          - div aria-label=“{{d.label}}”
            - “{{d.name}}”
            - “{{d.left}}”
            - button aria-label=“{{d.restoreLabel}}” type=“button” “Restore”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - svg
      - “New Workspace…”
    - button role=“menuitem” type=“button”
      - svg
      - “Workspace settings”
- if `{{membersOpen}}`
  - div role=“menu” aria-label=“Workspace members”
    - “{{membersHeading}}”
    - each `{{members}}` as `m`
      - div role=“menuitem”
        - “{{m.letter}}”
        - “{{m.name}}”
        - “{{m.role}}”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - svg
      - “Invite people…”
    - button role=“menuitem” type=“button”
      - svg
      - “Workspace settings”

## Copy

### Template

- “/”
- “Offline. 3 changes will be sent later”
- “Sending 3 changes…”
- “Workspaces”
- “All Workspaces”
- “Recently deleted”
- “Restore”
- “New Workspace…”
- “Workspace settings”
- “Workspace members”
- “Invite people…”

### Script (default data and state-switched copy)

- “Update required · 3 changes pending”
- “Reload”
- “Update”
- “Downloading Sigo 0.2.0, 45% · 3 changes pending”
- “Sigo 0.2.0 is ready · 3 changes pending”
- “Restart”
- “Your server is being updated · 3 changes pending”
- “Payments”
- “PAY”
- “Design Crit”
- “CRIT”
- “Side project”
- “SIDE”
- “Home lab”
- “LAB”
- “Growth”
- “, deleted,”
- “Restore”
- “, only you”
- “Ana”
- “Owner”
- “Leen”
- “Member”
- “zio-314 (you)”
- “Mei”
- “Ken”
- “Guest”
- “Sam”
- “, other pages of”
- “, switch Workspace”
- “New Task”
- “New Project”
- “New Document”
- “New Design”
- “New”
