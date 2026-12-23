<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Android · Explainers (AndroidExplainers)

- Source: [AndroidExplainers.dc.html](../AndroidExplainers.dc.html)
- Source hash: `sha256:caf478e66aa1cbb0`
- Page title: Android · Explainers
- Group: iPad / Android
- Preview size: 412 × 915
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | list / shared / empty / loading / reader / reading / selected / ask / ask-waiting / questions / comments / menu / share / share-private / review / review-secret / review-suspicious / review-update / offline / offline-uncached | "reader" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=list / shared / empty / reader / selected / ask / ask-waiting / questions / comments / menu / share / share-private / review / review-secret / review-suspicious / review-update / offline / offline-uncached | android | partial | 3 |
| view=loading / reading | android | not-started | 0 |

State screenshots (run `pnpm design:render AndroidExplainers` into `docs/design/export/AndroidExplainers/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=list | dark | `AndroidExplainers/view-list.dark.png` |
| view=list | light | `AndroidExplainers/view-list.light.png` |
| view=shared | dark | `AndroidExplainers/view-shared.dark.png` |
| view=shared | light | `AndroidExplainers/view-shared.light.png` |
| view=empty | dark | `AndroidExplainers/view-empty.dark.png` |
| view=empty | light | `AndroidExplainers/view-empty.light.png` |
| view=reader | dark | `AndroidExplainers/view-reader.dark.png` |
| view=reader | light | `AndroidExplainers/view-reader.light.png` |
| view=selected | dark | `AndroidExplainers/view-selected.dark.png` |
| view=selected | light | `AndroidExplainers/view-selected.light.png` |
| view=ask | dark | `AndroidExplainers/view-ask.dark.png` |
| view=ask | light | `AndroidExplainers/view-ask.light.png` |
| view=ask-waiting | dark | `AndroidExplainers/view-ask-waiting.dark.png` |
| view=ask-waiting | light | `AndroidExplainers/view-ask-waiting.light.png` |
| view=questions | dark | `AndroidExplainers/view-questions.dark.png` |
| view=questions | light | `AndroidExplainers/view-questions.light.png` |
| view=comments | dark | `AndroidExplainers/view-comments.dark.png` |
| view=comments | light | `AndroidExplainers/view-comments.light.png` |
| view=menu | dark | `AndroidExplainers/view-menu.dark.png` |
| view=menu | light | `AndroidExplainers/view-menu.light.png` |
| view=share | dark | `AndroidExplainers/view-share.dark.png` |
| view=share | light | `AndroidExplainers/view-share.light.png` |
| view=share-private | dark | `AndroidExplainers/view-share-private.dark.png` |
| view=share-private | light | `AndroidExplainers/view-share-private.light.png` |
| view=review | dark | `AndroidExplainers/view-review.dark.png` |
| view=review | light | `AndroidExplainers/view-review.light.png` |
| view=review-secret | dark | `AndroidExplainers/view-review-secret.dark.png` |
| view=review-secret | light | `AndroidExplainers/view-review-secret.light.png` |
| view=review-suspicious | dark | `AndroidExplainers/view-review-suspicious.dark.png` |
| view=review-suspicious | light | `AndroidExplainers/view-review-suspicious.light.png` |
| view=review-update | dark | `AndroidExplainers/view-review-update.dark.png` |
| view=review-update | light | `AndroidExplainers/view-review-update.light.png` |
| view=offline | dark | `AndroidExplainers/view-offline.dark.png` |
| view=offline | light | `AndroidExplainers/view-offline.light.png` |
| view=offline-uncached | dark | `AndroidExplainers/view-offline-uncached.dark.png` |
| view=offline-uncached | light | `AndroidExplainers/view-offline-uncached.light.png` |
| view=loading | dark | `AndroidExplainers/view-loading.dark.png` |
| view=loading | light | `AndroidExplainers/view-loading.light.png` |
| view=reading | dark | `AndroidExplainers/view-reading.dark.png` |
| view=reading | light | `AndroidExplainers/view-reading.light.png` |

## Shared components

- **IOSExplainers** (platform=android, theme={{theme}}, view={{view}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **IOSExplainers**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
