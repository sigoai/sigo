---
component: apps/desktop/src/web-surface/WebHostStatus.tsx#WebHostStatus
---

# WebHostStatus

What the main stage shows while the Web surface host has no page to show.

## Structure

- One card, 8px from the edges of the stage, as the page itself draws; a peek is in a native card already.
- 44px title row with the requested page's title, level with the window controls; it moves the window.
- Loading: centered neutral skeleton blocks, 672px wide at most.
- Failed: centered title, one sentence and at most one action.

## Variants

- None.

## States

- `loading`, `slow` (adds `Reload` after 10 seconds while the load continues), `unreachable`, `crashed`, `bundleMissing`, `originMissing`.

## Props mapping

| Board prop | Component prop | Notes                                                      |
| ---------- | -------------- | ---------------------------------------------------------- |
| `state`    | `phase`        | `WebHostPhase` published by `WebSurfaceController`         |
| -          | `headerInset`  | From the page edge to the window controls; none in a peek  |
| -          | `onRetry`      | `Reload` and `Try again`; calls `SigoWebSurface.retryLoad` |

## Tokens

- `surface-ground`, `surface-pane`, `line`, `fill-regular`, `fg`, `fg-muted`, `radius-card`, `radius-inner`, `text-body`, `text-body-lg`.

## Accessibility

- The skeleton is a `status` named `Loading <title>`; a failure is an `alert`.

## Do not

- Do not reproduce a page's layout in the skeleton: Web owns it.
- Do not use colored alert cards.
