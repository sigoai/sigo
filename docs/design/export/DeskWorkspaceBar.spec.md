<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DeskWorkspaceBar Workspace top bar (DeskWorkspaceBar)

- Source: [DeskWorkspaceBar.dc.html](../DeskWorkspaceBar.dc.html)
- Source hash: `sha256:a81c664e1054850f`
- Page title: Component · Workspace top bar
- Group: Shared components
- Preview size: 1440 × 120
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `tab` | enum | tasks / projects / documents / designs | "tasks" |
| `menu` | enum | closed / workspaces / recentlyDeleted / members | "closed" |
| `workspace` | enum | payments / personal | "payments" |
| `primary` | boolean | true / false | true |
| `offline` | boolean | true / false | false |
| `guest` | boolean | true / false | false |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| tab=tasks / projects / documents / designs, menu=closed / workspaces / recentlyDeleted / members, workspace=payments / personal, primary=true / false, platform=desktop, offline=false, guest=false | desktop | partial | 0 |
| tab=tasks / projects / documents / designs, menu=closed / workspaces / recentlyDeleted / members, workspace=payments / personal, primary=true / false, platform=web, offline=false, guest=false | web | partial | 0 |
| tab=tasks, menu=closed, workspace=payments, primary=true / false, offline=true / false, guest=true / false, platform=desktop | desktop | partial | 1 |
| tab=tasks, menu=closed, workspace=payments, primary=true / false, offline=true / false, guest=true / false, platform=web | web | partial | 1 |
| tab=projects, menu=closed, workspace=payments, primary=true / false, platform=desktop, offline=true / false, guest=true / false | desktop | partial | 1 |
| tab=projects, menu=closed, workspace=payments, primary=true / false, platform=web, offline=true / false, guest=true / false | web | partial | 1 |

State screenshots (run `pnpm design:render DeskWorkspaceBar` into `docs/design/export/DeskWorkspaceBar/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=members, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=members, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=members, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=members, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=members, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=members, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=members, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=members, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-members__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=members, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=members, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=members, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=members, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=members, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=members, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=projects, menu=members, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=members, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-members__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=closed, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=closed, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-closed__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=members, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=members, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=members, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=members, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=members, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=members, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=documents, menu=members, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=documents, menu=members, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-documents__menu-members__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=closed, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-closed__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=members, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=members, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=members, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=members, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=members, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=members, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=desktop, tab=designs, menu=members, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=desktop, tab=designs, menu=members, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-designs__menu-members__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=members, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=members, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=members, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=members, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=members, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=members, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=tasks, menu=members, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=tasks, menu=members, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-members__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=members, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=members, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=members, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=members, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=members, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=members, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=projects, menu=members, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=projects, menu=members, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-members__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=closed, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=closed, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-closed__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=members, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=members, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=members, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=members, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=members, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=members, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=documents, menu=members, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=documents, menu=members, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-documents__menu-members__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=closed, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=closed, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-closed__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=workspaces, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=workspaces, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=workspaces, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=workspaces, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-workspaces__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-recentlyDeleted__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=members, workspace=payments, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-payments__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=members, workspace=payments, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-payments__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=members, workspace=payments, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-payments__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=members, workspace=payments, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-payments__primary-false__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=members, workspace=personal, primary=true, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-personal__primary-true__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=members, workspace=personal, primary=true, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-personal__primary-true__offline-false__guest-false.light.png` |
| platform=web, tab=designs, menu=members, workspace=personal, primary=false, offline=false, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-personal__primary-false__offline-false__guest-false.dark.png` |
| platform=web, tab=designs, menu=members, workspace=personal, primary=false, offline=false, guest=false | light | `DeskWorkspaceBar/platform-web__tab-designs__menu-members__workspace-personal__primary-false__offline-false__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__guest-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__guest-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__guest-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__guest-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__guest-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__guest-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-true__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=true, offline=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-true__offline-false__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__guest-true.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__guest-false.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-true__guest-false.light.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__guest-true.dark.png` |
| platform=web, tab=tasks, menu=closed, workspace=payments, primary=false, offline=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-tasks__menu-closed__workspace-payments__primary-false__offline-false__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__guest-true.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, guest=false | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__guest-false.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, guest=false | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__guest-false.light.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, guest=true | dark | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__guest-true.dark.png` |
| platform=desktop, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, guest=true | light | `DeskWorkspaceBar/platform-desktop__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-true__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=true, offline=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-true__offline-false__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__guest-true.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, guest=false | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__guest-false.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=true, guest=false | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-true__guest-false.light.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, guest=true | dark | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__guest-true.dark.png` |
| platform=web, tab=projects, menu=closed, workspace=payments, primary=false, offline=false, guest=true | light | `DeskWorkspaceBar/platform-web__tab-projects__menu-closed__workspace-payments__primary-false__offline-false__guest-true.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-tile-`, `--fg-subtle`, `--fill-regular`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-tile`, `--status-attention`, `--surface-ground`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - button aria-label=“{{switcherLabel}}” aria-expanded=“{{switcherExpanded}}” type=“button”
    - “{{workspaceInitial}}”
    - “{{workspaceName}}”
    - svg
  - if `{{isPrivate}}`
    - svg
    - “Only you”
  - div role=“tablist” aria-label=“{{workspaceName}} tabs”
    - each `{{tabs}}` as `t`
      - button role=“tab” aria-selected=“{{t.selected}}” type=“button” “{{t.name}}”
  - if `{{isOffline}}`
    - span role=“status”
      - svg
      - “Offline · 3 changes pending”
  - button aria-label=“{{membersLabel}}” aria-expanded=“{{membersExpanded}}” type=“button”
    - each `{{members}}` as `m` “{{m.letter}}”
  - if `{{showInvite}}`
    - button type=“button”
      - svg
      - “Invite”
  - if `{{showPrimary}}`
    - button type=“button”
      - svg
      - “{{primaryLabel}}”
- if `{{switcherOpen}}`
  - div role=“menu” aria-label=“Workspaces”
    - each `{{workspaceMenu}}` as `b`
      - button role=“menuitemradio” aria-label=“{{b.label}}” aria-checked=“{{b.checked}}” type=“button”
        - if `{{b.isAll}}`
          - svg
        - if `{{b.isWorkspace}}`
        - “{{b.name}}”
        - if `{{b.private}}`
          - svg
        - “{{b.key}}”
        - if `{{b.isChecked}}`
          - svg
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
    - button role=“menuitem” type=“button” “New Workspace…”
    - button role=“menuitem” type=“button” “Workspace settings”
- if `{{membersOpen}}`
  - div role=“menu” aria-label=“Workspace members”
    - “{{membersHeading}}”
    - each `{{members}}` as `m`
      - div role=“menuitem”
        - “{{m.letter}}”
        - “{{m.name}}”
        - “{{m.role}}”
    - div role=“separator”
    - button role=“menuitem” type=“button” “Invite people…”
    - button role=“menuitem” type=“button” “Workspace settings”

## Copy

### Template

- “Only you”
- “{{workspaceName}} tabs”
- “Offline · 3 changes pending”
- “Invite”
- “Workspaces”
- “Recently deleted”
- “Restore”
- “New Workspace…”
- “Workspace settings”
- “Workspace members”
- “Invite people…”

### Script (default data and state-switched copy)

- “Personal”
- “ZIO”
- “Payments”
- “PAY”
- “Growth”
- “GRW”
- “Launch”
- “LCH”
- “Less than 1 day left”
- “, deleted,”
- “Restore”
- “Platform”
- “PLT”
- “All Workspaces”
- “, private”
- “zio-314 (you)”
- “Z”
- “Owner”
- “Mei”
- “M”
- “Leen”
- “L”
- “Member”
- “Guest”
- “, switch Workspace”
- “New Task”
- “New Project”
- “New Document”
- “New Design”
