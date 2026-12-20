---
board: DeskPlanUsage
component: apps/desktop/src/settings/PlanAndUsageSettingsPage.tsx#PlanAndUsageSettingsPage
ticket: SIGO-1120
---

# PlanAndUsageSettingsPage (Native Desktop)

Native Settings `Plan and usage` section (`DeskPlanUsage.dc.html`, Decisions 0143 & 0158, `DU-015`).

## Structure

- Renders inside the scrollable right column of the Settings window with zero `sigo.webview` usage.
- Three stacked sections (`gap-6`):
  - `Current plan`: plan name (`Free` / `Pro` / `Max`), optional `Used up today` capsule badge when exhausted, description, `Compare plans` ghost button, and primary/secondary plan action button.
  - `Usage`: local-free explanatory caption, `Cloud computer` / `Cloud computer today` row with 80% meter (`role="meter"`, `bg-status-attention` when >= 80%), optional exhausted notice, and per-cloud-environment rows showing status dot and Bot occupancy from the read-only Bots slice (`SIGO-1106`).
  - `AI models`: interactive row navigating directly to the native `Models` section.

## Variants

- Signed-out guidance card with `Sign in` button routing to `Account and devices`.
- Loading (`role="status"`), Error (`role="alert"` + `Try again`), and populated `free` / `pro` / `max` / quota-exhausted views.

## States

- `platform`: desktop / web
- `plan`: free / pro / proYearly / max / canceling / pastDue / appStore

## Props mapping

| Board prop | Component prop                                 | Notes                                            |
| ---------- | ---------------------------------------------- | ------------------------------------------------ |
| `platform` | native desktop                                 | Rendered natively inside the Settings window     |
| `plan`     | `initialUsage` / `SigoAccount.fetchCloudUsage` | Drives `Free`, `Pro`, `Max`, and exhausted views |

## Tokens

- `surface-card`, `surface-ground`, `fill-regular`, `fill-strong`, `accent`, `fg`, `fg-muted`, `fg-subtle`, `line-hair`, `status-attention`, `status-done`, `radius-card`, `radius-capsule`, `text-body-lg`, `text-body`, `text-label`, `text-caption`.

## Accessibility

- Usage meter exposes `role="meter"` and `accessibilityLabel="Cloud computer today"`.
- `AI models` navigation row and all buttons expose `role="button"`, `focusable`, `accessibilityLabel`, and Enter/Space keyboard activation.

## Do not

- Do not wake hibernated cloud computers when loading this page (`fetch_cloud_usage` is strictly zero-wake).
- Do not open a `WKWebView` or stacked modal dialog from this page.
