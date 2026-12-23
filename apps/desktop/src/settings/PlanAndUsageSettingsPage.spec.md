---
board: DeskPlanUsage
component: apps/desktop/src/settings/PlanAndUsageSettingsPage.tsx#PlanAndUsageSettingsPage
ticket: SIGO-1120
---

# PlanAndUsageSettingsPage (Native Desktop)

Plan, a page inside Account (`DeskPlanUsage.dc.html`, Decisions 0143 and 0167).

## Structure

- A bold sentence with its button comes first only when the plan is about to change, a payment failed, or today's cloud computer time is used up. No tint.
- The plan's name, what it includes, and one button: `Upgrade to Pro` or `Manage billing`. Then `Compare plans`.
- `Usage`: only what has a limit, as plain numbers, no bars. From 80% the number is `fg` and says what is left. Red is for what needs an answer.

## Variants

- Signed out, loading, error with `Try again`, Free, Pro, Max.

## States

- `platform`: desktop / web
- `plan`: free / pro / proYearly / max / canceling / pastDue / appStore / error

## Props mapping

| Board prop | Component prop                                 | Notes                                                |
| ---------- | ---------------------------------------------- | ---------------------------------------------------- |
| `platform` | native desktop                                 | Drawn in the Settings window                         |
| `plan`     | `initialUsage` / `SigoAccount.fetchCloudUsage` | Billing states wait for billing data from the server |

## Tokens

- `surface-pane`, `fill-regular`, `fill-hover`, `fill-primary`, `fg-on-primary`, `fg`, `fg-muted`, `fg-subtle`, `radius-capsule`, `text-body`, `text-label`.

## Accessibility

- Loading uses `role="status"`, errors use `role="alert"`. Each row reads as its name and its value.

## Do not

- Do not wake sleeping cloud computers when loading this page (`fetch_cloud_usage` never does).
- Do not open a `WKWebView` from this page.
