---
component: apps/desktop/src/web-surface/WebHostStatus.tsx#WebHostStatus
---

# WebHostStatus

What the main stage shows while the Web surface host has no page to show.

## Structure

- 52px title row with the requested page's title, aligned with the page's own top row.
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
| -          | `onRetry`      | `Reload` and `Try again`; calls `SigoWebSurface.retryLoad` |

## Tokens

- `surface-ground`, `fill-regular`, `fg`, `fg-muted`, `radius-inner`, `text-body`, `text-body-lg`.

## Accessibility

- The skeleton is a `status` named `Loading <title>`; a failure is an `alert`.

## Do not

- Do not reproduce a page's layout in the skeleton: Web owns it.
- Do not use colored alert cards.
