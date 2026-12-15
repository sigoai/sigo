<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Android · Explainers (AndroidExplainers)

- Source: [AndroidExplainers.dc.html](../AndroidExplainers.dc.html)
- Source hash: `sha256:0010151fa067ae67`
- Page title: Android - Explainers
- Group: iPad / Android
- Preview size: 412 × 915
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | list / list-older / list-shared / list-empty / reader / reader-shared / reader-public / reader-public-behind / selected / markers / follow-up / follow-up-new / follow-up-waiting / follow-up-answer / comment / comment-thread / inbox-request / approve / approve-secret / approve-suspicious / approve-name / approve-update | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=list / list-older / list-shared / list-empty / reader / reader-shared / reader-public / reader-public-behind / selected / markers / follow-up / follow-up-new / follow-up-waiting / follow-up-answer / comment / comment-thread / inbox-request / approve / approve-secret / approve-suspicious / approve-name / approve-update | android | not-started | 0 |

State screenshots (run `pnpm design:render AndroidExplainers` into `docs/design/export/AndroidExplainers/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=list | dark | `AndroidExplainers/view-list.dark.png` |
| view=list | light | `AndroidExplainers/view-list.light.png` |
| view=list-older | dark | `AndroidExplainers/view-list-older.dark.png` |
| view=list-older | light | `AndroidExplainers/view-list-older.light.png` |
| view=list-shared | dark | `AndroidExplainers/view-list-shared.dark.png` |
| view=list-shared | light | `AndroidExplainers/view-list-shared.light.png` |
| view=list-empty | dark | `AndroidExplainers/view-list-empty.dark.png` |
| view=list-empty | light | `AndroidExplainers/view-list-empty.light.png` |
| view=reader | dark | `AndroidExplainers/view-reader.dark.png` |
| view=reader | light | `AndroidExplainers/view-reader.light.png` |
| view=reader-shared | dark | `AndroidExplainers/view-reader-shared.dark.png` |
| view=reader-shared | light | `AndroidExplainers/view-reader-shared.light.png` |
| view=reader-public | dark | `AndroidExplainers/view-reader-public.dark.png` |
| view=reader-public | light | `AndroidExplainers/view-reader-public.light.png` |
| view=reader-public-behind | dark | `AndroidExplainers/view-reader-public-behind.dark.png` |
| view=reader-public-behind | light | `AndroidExplainers/view-reader-public-behind.light.png` |
| view=selected | dark | `AndroidExplainers/view-selected.dark.png` |
| view=selected | light | `AndroidExplainers/view-selected.light.png` |
| view=markers | dark | `AndroidExplainers/view-markers.dark.png` |
| view=markers | light | `AndroidExplainers/view-markers.light.png` |
| view=follow-up | dark | `AndroidExplainers/view-follow-up.dark.png` |
| view=follow-up | light | `AndroidExplainers/view-follow-up.light.png` |
| view=follow-up-new | dark | `AndroidExplainers/view-follow-up-new.dark.png` |
| view=follow-up-new | light | `AndroidExplainers/view-follow-up-new.light.png` |
| view=follow-up-waiting | dark | `AndroidExplainers/view-follow-up-waiting.dark.png` |
| view=follow-up-waiting | light | `AndroidExplainers/view-follow-up-waiting.light.png` |
| view=follow-up-answer | dark | `AndroidExplainers/view-follow-up-answer.dark.png` |
| view=follow-up-answer | light | `AndroidExplainers/view-follow-up-answer.light.png` |
| view=comment | dark | `AndroidExplainers/view-comment.dark.png` |
| view=comment | light | `AndroidExplainers/view-comment.light.png` |
| view=comment-thread | dark | `AndroidExplainers/view-comment-thread.dark.png` |
| view=comment-thread | light | `AndroidExplainers/view-comment-thread.light.png` |
| view=inbox-request | dark | `AndroidExplainers/view-inbox-request.dark.png` |
| view=inbox-request | light | `AndroidExplainers/view-inbox-request.light.png` |
| view=approve | dark | `AndroidExplainers/view-approve.dark.png` |
| view=approve | light | `AndroidExplainers/view-approve.light.png` |
| view=approve-secret | dark | `AndroidExplainers/view-approve-secret.dark.png` |
| view=approve-secret | light | `AndroidExplainers/view-approve-secret.light.png` |
| view=approve-suspicious | dark | `AndroidExplainers/view-approve-suspicious.dark.png` |
| view=approve-suspicious | light | `AndroidExplainers/view-approve-suspicious.light.png` |
| view=approve-name | dark | `AndroidExplainers/view-approve-name.dark.png` |
| view=approve-name | light | `AndroidExplainers/view-approve-name.light.png` |
| view=approve-update | dark | `AndroidExplainers/view-approve-update.dark.png` |
| view=approve-update | light | `AndroidExplainers/view-approve-update.light.png` |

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
