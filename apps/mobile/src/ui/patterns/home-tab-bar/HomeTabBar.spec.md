---
component: apps/mobile/src/ui/patterns/home-tab-bar/HomeTabBar.tsx#HomeTabBar
---

# HomeTabBar

The first pages of the app and the system's tab bar under them: `Terminals`, `Bots`, `Tasks` and `Search`. Rule T14, [design decision 0234](../../../../../../docs/design/decisions/0234-the-phone-starts-with-terminals.md), board [PhoneTabs](../../../../../../docs/design/PhoneTabs.dc.html). A wide screen has its tabs in the list column instead (`ColumnHome`, [design decision 0235](../../../../../../docs/design/decisions/0235-wide-screens-put-the-list-beside-what-is-open.md)).

## Structure

- A local `ExpoRoot` with the routes `index` (`Terminals`), `bots`, `tasks` and `search`, each with the page that the caller gives.
- `NativeTabs` draws the bar, its material, its words, the chosen tab and the change between tabs. The icons are the template pictures `apps/mobile/assets/tab-*.png`: a thin line, filled when chosen.

## Variants

- iOS: Liquid Glass. `Search` is the round button beside the tabs (`role="search"`), and its field takes the place of the bar.
- Android: the Material 3 bar on `surface-card` with the three tabs. Search opens from the app bar of the list, not from here.

## States

- `selected`: one of the four. Each page keeps its state while another one shows.
- `badge`: how many need the person. No badge at zero, `99+` above 99.
- `hidden`: no bar, while the pages stay mounted.

## Props mapping

| Code prop               | Notes                                                                 |
| ----------------------- | --------------------------------------------------------------------- |
| `items`                 | Label, icon, count and what a screen reader says of the count         |
| `selected` / `onSelect` | Both ways with the shell, for notifications and links that open a tab |
| `pages`                 | The four pages                                                        |
| `hidden`                | Hides the bar                                                         |

## Tokens

- `fg`: the chosen tab. Android: `fg-muted` for the others, `accent-dim` behind the chosen icon, `surface-card` for the bar.
- `status-attention` with `fg-on-danger`: the badge on Android. iOS has the red of the system.

## Accessibility

- The system gives the role and the selection. The label has the count: `Terminals, 2 need you`.
- Reduce Transparency and Reduce Motion are the system's.

## Do not

- Do not draw a bar, a capsule or a glass by hand, and do not set its height.
- On iOS, do not paint the bar, let it shrink on scroll, or take away the blur at its edge.
- Do not let the routes take links for scan, terminals or the account: the shell handles them.
- Do not keep room for the bar with a fixed number.
