<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DeskSpaceBar Space top bar (DeskSpaceBar)

- Source: [DeskSpaceBar.dc.html](../DeskSpaceBar.dc.html)
- Source hash: `sha256:a3bc1b706fc7a666`
- Page title: Component · Space top bar
- Group: Shared components
- Preview size: 1440 × 120
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `tab` | enum | tasks / pages / designs | "tasks" |
| `menu` | enum | closed / spaces / recentlyDeleted / members | "closed" |
| `space` | enum | payments / personal | "payments" |
| `primary` | boolean | true / false | true |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| tab=tasks / pages / designs, menu=closed / spaces / recentlyDeleted / members, space=payments / personal, primary=true / false, platform=desktop | desktop | not-started | 0 |
| tab=tasks / pages / designs, menu=closed / spaces / recentlyDeleted / members, space=payments / personal, primary=true / false, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskSpaceBar` into `docs/design/export/DeskSpaceBar/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, tab=tasks, menu=closed, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-closed__space-payments__primary-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-closed__space-payments__primary-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-closed__space-payments__primary-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-closed__space-payments__primary-false.light.png` |
| platform=desktop, tab=tasks, menu=closed, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-closed__space-personal__primary-true.dark.png` |
| platform=desktop, tab=tasks, menu=closed, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-closed__space-personal__primary-true.light.png` |
| platform=desktop, tab=tasks, menu=closed, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-closed__space-personal__primary-false.dark.png` |
| platform=desktop, tab=tasks, menu=closed, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-closed__space-personal__primary-false.light.png` |
| platform=desktop, tab=tasks, menu=spaces, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-spaces__space-payments__primary-true.dark.png` |
| platform=desktop, tab=tasks, menu=spaces, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-spaces__space-payments__primary-true.light.png` |
| platform=desktop, tab=tasks, menu=spaces, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-spaces__space-payments__primary-false.dark.png` |
| platform=desktop, tab=tasks, menu=spaces, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-spaces__space-payments__primary-false.light.png` |
| platform=desktop, tab=tasks, menu=spaces, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-spaces__space-personal__primary-true.dark.png` |
| platform=desktop, tab=tasks, menu=spaces, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-spaces__space-personal__primary-true.light.png` |
| platform=desktop, tab=tasks, menu=spaces, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-spaces__space-personal__primary-false.dark.png` |
| platform=desktop, tab=tasks, menu=spaces, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-spaces__space-personal__primary-false.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__space-payments__primary-true.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__space-payments__primary-true.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__space-payments__primary-false.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__space-payments__primary-false.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__space-personal__primary-true.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__space-personal__primary-true.light.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__space-personal__primary-false.dark.png` |
| platform=desktop, tab=tasks, menu=recentlyDeleted, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-recentlyDeleted__space-personal__primary-false.light.png` |
| platform=desktop, tab=tasks, menu=members, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-members__space-payments__primary-true.dark.png` |
| platform=desktop, tab=tasks, menu=members, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-members__space-payments__primary-true.light.png` |
| platform=desktop, tab=tasks, menu=members, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-members__space-payments__primary-false.dark.png` |
| platform=desktop, tab=tasks, menu=members, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-members__space-payments__primary-false.light.png` |
| platform=desktop, tab=tasks, menu=members, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-members__space-personal__primary-true.dark.png` |
| platform=desktop, tab=tasks, menu=members, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-members__space-personal__primary-true.light.png` |
| platform=desktop, tab=tasks, menu=members, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-tasks__menu-members__space-personal__primary-false.dark.png` |
| platform=desktop, tab=tasks, menu=members, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-tasks__menu-members__space-personal__primary-false.light.png` |
| platform=desktop, tab=pages, menu=closed, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-closed__space-payments__primary-true.dark.png` |
| platform=desktop, tab=pages, menu=closed, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-closed__space-payments__primary-true.light.png` |
| platform=desktop, tab=pages, menu=closed, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-closed__space-payments__primary-false.dark.png` |
| platform=desktop, tab=pages, menu=closed, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-closed__space-payments__primary-false.light.png` |
| platform=desktop, tab=pages, menu=closed, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-closed__space-personal__primary-true.dark.png` |
| platform=desktop, tab=pages, menu=closed, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-closed__space-personal__primary-true.light.png` |
| platform=desktop, tab=pages, menu=closed, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-closed__space-personal__primary-false.dark.png` |
| platform=desktop, tab=pages, menu=closed, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-closed__space-personal__primary-false.light.png` |
| platform=desktop, tab=pages, menu=spaces, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-spaces__space-payments__primary-true.dark.png` |
| platform=desktop, tab=pages, menu=spaces, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-spaces__space-payments__primary-true.light.png` |
| platform=desktop, tab=pages, menu=spaces, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-spaces__space-payments__primary-false.dark.png` |
| platform=desktop, tab=pages, menu=spaces, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-spaces__space-payments__primary-false.light.png` |
| platform=desktop, tab=pages, menu=spaces, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-spaces__space-personal__primary-true.dark.png` |
| platform=desktop, tab=pages, menu=spaces, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-spaces__space-personal__primary-true.light.png` |
| platform=desktop, tab=pages, menu=spaces, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-spaces__space-personal__primary-false.dark.png` |
| platform=desktop, tab=pages, menu=spaces, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-spaces__space-personal__primary-false.light.png` |
| platform=desktop, tab=pages, menu=recentlyDeleted, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-recentlyDeleted__space-payments__primary-true.dark.png` |
| platform=desktop, tab=pages, menu=recentlyDeleted, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-recentlyDeleted__space-payments__primary-true.light.png` |
| platform=desktop, tab=pages, menu=recentlyDeleted, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-recentlyDeleted__space-payments__primary-false.dark.png` |
| platform=desktop, tab=pages, menu=recentlyDeleted, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-recentlyDeleted__space-payments__primary-false.light.png` |
| platform=desktop, tab=pages, menu=recentlyDeleted, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-recentlyDeleted__space-personal__primary-true.dark.png` |
| platform=desktop, tab=pages, menu=recentlyDeleted, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-recentlyDeleted__space-personal__primary-true.light.png` |
| platform=desktop, tab=pages, menu=recentlyDeleted, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-recentlyDeleted__space-personal__primary-false.dark.png` |
| platform=desktop, tab=pages, menu=recentlyDeleted, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-recentlyDeleted__space-personal__primary-false.light.png` |
| platform=desktop, tab=pages, menu=members, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-members__space-payments__primary-true.dark.png` |
| platform=desktop, tab=pages, menu=members, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-members__space-payments__primary-true.light.png` |
| platform=desktop, tab=pages, menu=members, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-members__space-payments__primary-false.dark.png` |
| platform=desktop, tab=pages, menu=members, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-members__space-payments__primary-false.light.png` |
| platform=desktop, tab=pages, menu=members, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-members__space-personal__primary-true.dark.png` |
| platform=desktop, tab=pages, menu=members, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-members__space-personal__primary-true.light.png` |
| platform=desktop, tab=pages, menu=members, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-pages__menu-members__space-personal__primary-false.dark.png` |
| platform=desktop, tab=pages, menu=members, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-pages__menu-members__space-personal__primary-false.light.png` |
| platform=desktop, tab=designs, menu=closed, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-closed__space-payments__primary-true.dark.png` |
| platform=desktop, tab=designs, menu=closed, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-closed__space-payments__primary-true.light.png` |
| platform=desktop, tab=designs, menu=closed, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-closed__space-payments__primary-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-closed__space-payments__primary-false.light.png` |
| platform=desktop, tab=designs, menu=closed, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-closed__space-personal__primary-true.dark.png` |
| platform=desktop, tab=designs, menu=closed, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-closed__space-personal__primary-true.light.png` |
| platform=desktop, tab=designs, menu=closed, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-closed__space-personal__primary-false.dark.png` |
| platform=desktop, tab=designs, menu=closed, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-closed__space-personal__primary-false.light.png` |
| platform=desktop, tab=designs, menu=spaces, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-spaces__space-payments__primary-true.dark.png` |
| platform=desktop, tab=designs, menu=spaces, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-spaces__space-payments__primary-true.light.png` |
| platform=desktop, tab=designs, menu=spaces, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-spaces__space-payments__primary-false.dark.png` |
| platform=desktop, tab=designs, menu=spaces, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-spaces__space-payments__primary-false.light.png` |
| platform=desktop, tab=designs, menu=spaces, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-spaces__space-personal__primary-true.dark.png` |
| platform=desktop, tab=designs, menu=spaces, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-spaces__space-personal__primary-true.light.png` |
| platform=desktop, tab=designs, menu=spaces, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-spaces__space-personal__primary-false.dark.png` |
| platform=desktop, tab=designs, menu=spaces, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-spaces__space-personal__primary-false.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__space-payments__primary-true.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__space-payments__primary-true.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__space-payments__primary-false.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__space-payments__primary-false.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__space-personal__primary-true.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__space-personal__primary-true.light.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__space-personal__primary-false.dark.png` |
| platform=desktop, tab=designs, menu=recentlyDeleted, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-recentlyDeleted__space-personal__primary-false.light.png` |
| platform=desktop, tab=designs, menu=members, space=payments, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-members__space-payments__primary-true.dark.png` |
| platform=desktop, tab=designs, menu=members, space=payments, primary=true | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-members__space-payments__primary-true.light.png` |
| platform=desktop, tab=designs, menu=members, space=payments, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-members__space-payments__primary-false.dark.png` |
| platform=desktop, tab=designs, menu=members, space=payments, primary=false | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-members__space-payments__primary-false.light.png` |
| platform=desktop, tab=designs, menu=members, space=personal, primary=true | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-members__space-personal__primary-true.dark.png` |
| platform=desktop, tab=designs, menu=members, space=personal, primary=true | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-members__space-personal__primary-true.light.png` |
| platform=desktop, tab=designs, menu=members, space=personal, primary=false | dark | `DeskSpaceBar/platform-desktop__tab-designs__menu-members__space-personal__primary-false.dark.png` |
| platform=desktop, tab=designs, menu=members, space=personal, primary=false | light | `DeskSpaceBar/platform-desktop__tab-designs__menu-members__space-personal__primary-false.light.png` |
| platform=web, tab=tasks, menu=closed, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-closed__space-payments__primary-true.dark.png` |
| platform=web, tab=tasks, menu=closed, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-tasks__menu-closed__space-payments__primary-true.light.png` |
| platform=web, tab=tasks, menu=closed, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-closed__space-payments__primary-false.dark.png` |
| platform=web, tab=tasks, menu=closed, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-tasks__menu-closed__space-payments__primary-false.light.png` |
| platform=web, tab=tasks, menu=closed, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-closed__space-personal__primary-true.dark.png` |
| platform=web, tab=tasks, menu=closed, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-tasks__menu-closed__space-personal__primary-true.light.png` |
| platform=web, tab=tasks, menu=closed, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-closed__space-personal__primary-false.dark.png` |
| platform=web, tab=tasks, menu=closed, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-tasks__menu-closed__space-personal__primary-false.light.png` |
| platform=web, tab=tasks, menu=spaces, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-spaces__space-payments__primary-true.dark.png` |
| platform=web, tab=tasks, menu=spaces, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-tasks__menu-spaces__space-payments__primary-true.light.png` |
| platform=web, tab=tasks, menu=spaces, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-spaces__space-payments__primary-false.dark.png` |
| platform=web, tab=tasks, menu=spaces, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-tasks__menu-spaces__space-payments__primary-false.light.png` |
| platform=web, tab=tasks, menu=spaces, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-spaces__space-personal__primary-true.dark.png` |
| platform=web, tab=tasks, menu=spaces, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-tasks__menu-spaces__space-personal__primary-true.light.png` |
| platform=web, tab=tasks, menu=spaces, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-spaces__space-personal__primary-false.dark.png` |
| platform=web, tab=tasks, menu=spaces, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-tasks__menu-spaces__space-personal__primary-false.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-recentlyDeleted__space-payments__primary-true.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-tasks__menu-recentlyDeleted__space-payments__primary-true.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-recentlyDeleted__space-payments__primary-false.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-tasks__menu-recentlyDeleted__space-payments__primary-false.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-recentlyDeleted__space-personal__primary-true.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-tasks__menu-recentlyDeleted__space-personal__primary-true.light.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-recentlyDeleted__space-personal__primary-false.dark.png` |
| platform=web, tab=tasks, menu=recentlyDeleted, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-tasks__menu-recentlyDeleted__space-personal__primary-false.light.png` |
| platform=web, tab=tasks, menu=members, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-members__space-payments__primary-true.dark.png` |
| platform=web, tab=tasks, menu=members, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-tasks__menu-members__space-payments__primary-true.light.png` |
| platform=web, tab=tasks, menu=members, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-members__space-payments__primary-false.dark.png` |
| platform=web, tab=tasks, menu=members, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-tasks__menu-members__space-payments__primary-false.light.png` |
| platform=web, tab=tasks, menu=members, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-members__space-personal__primary-true.dark.png` |
| platform=web, tab=tasks, menu=members, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-tasks__menu-members__space-personal__primary-true.light.png` |
| platform=web, tab=tasks, menu=members, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-tasks__menu-members__space-personal__primary-false.dark.png` |
| platform=web, tab=tasks, menu=members, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-tasks__menu-members__space-personal__primary-false.light.png` |
| platform=web, tab=pages, menu=closed, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-pages__menu-closed__space-payments__primary-true.dark.png` |
| platform=web, tab=pages, menu=closed, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-pages__menu-closed__space-payments__primary-true.light.png` |
| platform=web, tab=pages, menu=closed, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-pages__menu-closed__space-payments__primary-false.dark.png` |
| platform=web, tab=pages, menu=closed, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-pages__menu-closed__space-payments__primary-false.light.png` |
| platform=web, tab=pages, menu=closed, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-pages__menu-closed__space-personal__primary-true.dark.png` |
| platform=web, tab=pages, menu=closed, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-pages__menu-closed__space-personal__primary-true.light.png` |
| platform=web, tab=pages, menu=closed, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-pages__menu-closed__space-personal__primary-false.dark.png` |
| platform=web, tab=pages, menu=closed, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-pages__menu-closed__space-personal__primary-false.light.png` |
| platform=web, tab=pages, menu=spaces, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-pages__menu-spaces__space-payments__primary-true.dark.png` |
| platform=web, tab=pages, menu=spaces, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-pages__menu-spaces__space-payments__primary-true.light.png` |
| platform=web, tab=pages, menu=spaces, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-pages__menu-spaces__space-payments__primary-false.dark.png` |
| platform=web, tab=pages, menu=spaces, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-pages__menu-spaces__space-payments__primary-false.light.png` |
| platform=web, tab=pages, menu=spaces, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-pages__menu-spaces__space-personal__primary-true.dark.png` |
| platform=web, tab=pages, menu=spaces, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-pages__menu-spaces__space-personal__primary-true.light.png` |
| platform=web, tab=pages, menu=spaces, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-pages__menu-spaces__space-personal__primary-false.dark.png` |
| platform=web, tab=pages, menu=spaces, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-pages__menu-spaces__space-personal__primary-false.light.png` |
| platform=web, tab=pages, menu=recentlyDeleted, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-pages__menu-recentlyDeleted__space-payments__primary-true.dark.png` |
| platform=web, tab=pages, menu=recentlyDeleted, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-pages__menu-recentlyDeleted__space-payments__primary-true.light.png` |
| platform=web, tab=pages, menu=recentlyDeleted, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-pages__menu-recentlyDeleted__space-payments__primary-false.dark.png` |
| platform=web, tab=pages, menu=recentlyDeleted, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-pages__menu-recentlyDeleted__space-payments__primary-false.light.png` |
| platform=web, tab=pages, menu=recentlyDeleted, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-pages__menu-recentlyDeleted__space-personal__primary-true.dark.png` |
| platform=web, tab=pages, menu=recentlyDeleted, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-pages__menu-recentlyDeleted__space-personal__primary-true.light.png` |
| platform=web, tab=pages, menu=recentlyDeleted, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-pages__menu-recentlyDeleted__space-personal__primary-false.dark.png` |
| platform=web, tab=pages, menu=recentlyDeleted, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-pages__menu-recentlyDeleted__space-personal__primary-false.light.png` |
| platform=web, tab=pages, menu=members, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-pages__menu-members__space-payments__primary-true.dark.png` |
| platform=web, tab=pages, menu=members, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-pages__menu-members__space-payments__primary-true.light.png` |
| platform=web, tab=pages, menu=members, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-pages__menu-members__space-payments__primary-false.dark.png` |
| platform=web, tab=pages, menu=members, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-pages__menu-members__space-payments__primary-false.light.png` |
| platform=web, tab=pages, menu=members, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-pages__menu-members__space-personal__primary-true.dark.png` |
| platform=web, tab=pages, menu=members, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-pages__menu-members__space-personal__primary-true.light.png` |
| platform=web, tab=pages, menu=members, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-pages__menu-members__space-personal__primary-false.dark.png` |
| platform=web, tab=pages, menu=members, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-pages__menu-members__space-personal__primary-false.light.png` |
| platform=web, tab=designs, menu=closed, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-designs__menu-closed__space-payments__primary-true.dark.png` |
| platform=web, tab=designs, menu=closed, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-designs__menu-closed__space-payments__primary-true.light.png` |
| platform=web, tab=designs, menu=closed, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-designs__menu-closed__space-payments__primary-false.dark.png` |
| platform=web, tab=designs, menu=closed, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-designs__menu-closed__space-payments__primary-false.light.png` |
| platform=web, tab=designs, menu=closed, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-designs__menu-closed__space-personal__primary-true.dark.png` |
| platform=web, tab=designs, menu=closed, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-designs__menu-closed__space-personal__primary-true.light.png` |
| platform=web, tab=designs, menu=closed, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-designs__menu-closed__space-personal__primary-false.dark.png` |
| platform=web, tab=designs, menu=closed, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-designs__menu-closed__space-personal__primary-false.light.png` |
| platform=web, tab=designs, menu=spaces, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-designs__menu-spaces__space-payments__primary-true.dark.png` |
| platform=web, tab=designs, menu=spaces, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-designs__menu-spaces__space-payments__primary-true.light.png` |
| platform=web, tab=designs, menu=spaces, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-designs__menu-spaces__space-payments__primary-false.dark.png` |
| platform=web, tab=designs, menu=spaces, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-designs__menu-spaces__space-payments__primary-false.light.png` |
| platform=web, tab=designs, menu=spaces, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-designs__menu-spaces__space-personal__primary-true.dark.png` |
| platform=web, tab=designs, menu=spaces, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-designs__menu-spaces__space-personal__primary-true.light.png` |
| platform=web, tab=designs, menu=spaces, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-designs__menu-spaces__space-personal__primary-false.dark.png` |
| platform=web, tab=designs, menu=spaces, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-designs__menu-spaces__space-personal__primary-false.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-designs__menu-recentlyDeleted__space-payments__primary-true.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-designs__menu-recentlyDeleted__space-payments__primary-true.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-designs__menu-recentlyDeleted__space-payments__primary-false.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-designs__menu-recentlyDeleted__space-payments__primary-false.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-designs__menu-recentlyDeleted__space-personal__primary-true.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-designs__menu-recentlyDeleted__space-personal__primary-true.light.png` |
| platform=web, tab=designs, menu=recentlyDeleted, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-designs__menu-recentlyDeleted__space-personal__primary-false.dark.png` |
| platform=web, tab=designs, menu=recentlyDeleted, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-designs__menu-recentlyDeleted__space-personal__primary-false.light.png` |
| platform=web, tab=designs, menu=members, space=payments, primary=true | dark | `DeskSpaceBar/platform-web__tab-designs__menu-members__space-payments__primary-true.dark.png` |
| platform=web, tab=designs, menu=members, space=payments, primary=true | light | `DeskSpaceBar/platform-web__tab-designs__menu-members__space-payments__primary-true.light.png` |
| platform=web, tab=designs, menu=members, space=payments, primary=false | dark | `DeskSpaceBar/platform-web__tab-designs__menu-members__space-payments__primary-false.dark.png` |
| platform=web, tab=designs, menu=members, space=payments, primary=false | light | `DeskSpaceBar/platform-web__tab-designs__menu-members__space-payments__primary-false.light.png` |
| platform=web, tab=designs, menu=members, space=personal, primary=true | dark | `DeskSpaceBar/platform-web__tab-designs__menu-members__space-personal__primary-true.dark.png` |
| platform=web, tab=designs, menu=members, space=personal, primary=true | light | `DeskSpaceBar/platform-web__tab-designs__menu-members__space-personal__primary-true.light.png` |
| platform=web, tab=designs, menu=members, space=personal, primary=false | dark | `DeskSpaceBar/platform-web__tab-designs__menu-members__space-personal__primary-false.dark.png` |
| platform=web, tab=designs, menu=members, space=personal, primary=false | light | `DeskSpaceBar/platform-web__tab-designs__menu-members__space-personal__primary-false.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-tile-`, `--fg-subtle`, `--fill-regular`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-tile`, `--status-attention`, `--surface-ground`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - button aria-label=“{{switcherLabel}}” aria-expanded=“{{switcherExpanded}}” type=“button”
    - “{{boardInitial}}”
    - “{{boardName}}”
    - svg
  - if `{{isPrivate}}`
    - svg
    - “Only you”
  - div role=“tablist” aria-label=“{{boardName}} tabs”
    - each `{{tabs}}` as `t`
      - button role=“tab” aria-selected=“{{t.selected}}” type=“button” “{{t.name}}”
  - button aria-label=“{{membersLabel}}” aria-expanded=“{{membersExpanded}}” type=“button”
    - each `{{members}}` as `m` “{{m.letter}}”
  - button type=“button”
    - svg
    - “Invite”
  - if `{{showPrimary}}`
    - button type=“button”
      - svg
      - “{{primaryLabel}}”
- if `{{switcherOpen}}`
  - div role=“menu” aria-label=“Spaces”
    - each `{{boardMenu}}` as `b`
      - button role=“menuitemradio” aria-label=“{{b.label}}” aria-checked=“{{b.checked}}” type=“button”
        - if `{{b.isAll}}`
          - svg
        - if `{{b.isBoard}}`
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
    - button role=“menuitem” type=“button” “New Space…”
    - button role=“menuitem” type=“button” “Space settings”
- if `{{membersOpen}}`
  - div role=“menu” aria-label=“Space members”
    - “{{membersHeading}}”
    - each `{{members}}` as `m`
      - div role=“menuitem”
        - “{{m.letter}}”
        - “{{m.name}}”
        - “{{m.role}}”
    - div role=“separator”
    - button role=“menuitem” type=“button” “Invite people…”
    - button role=“menuitem” type=“button” “Space settings”

## Copy

### Template

- “Only you”
- “{{boardName}} tabs”
- “Invite”
- “Spaces”
- “Recently deleted”
- “Restore”
- “New Space…”
- “Space settings”
- “Space members”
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
- “All Spaces”
- “, private”
- “zio-314 (you)”
- “Z”
- “Owner”
- “Mei”
- “M”
- “Member”
- “Leen”
- “L”
- “, switch Space”
- “New Task”
- “New Page”
- “New Design”
