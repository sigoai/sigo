<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Lark verification and Workspace access (IOSLarkAccess)

- Source: [IOSLarkAccess.dc.html](../IOSLarkAccess.dc.html)
- Source hash: `sha256:6b77f9302b907b7e`
- Page title: iOS · Lark verification and Workspace access
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | reminder / deadline / paused / checking / slow / cancelled / failed / offline / restored / invitation / link / guest / ask / verified / requesting / requested / requestFailed / automatic / joining / joined / expired / wrongCompany / removalNotice / removed | "reminder" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=reminder / deadline / paused / checking / slow / cancelled / failed / offline / restored | ios | not-started | 0 |
| platform=ios, state=invitation / link / guest / ask / verified / requesting / requested / requestFailed / automatic / joining / joined / expired / wrongCompany | ios | not-started | 0 |
| platform=ios, state=removalNotice / removed | ios | not-started | 0 |
| platform=android, state=reminder / deadline / paused / checking / slow / cancelled / failed / offline / restored | android | not-started | 0 |
| platform=android, state=invitation / link / guest / ask / verified / requesting / requested / requestFailed / automatic / joining / joined / expired / wrongCompany | android | not-started | 0 |
| platform=android, state=removalNotice / removed | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSLarkAccess` into `docs/design/export/IOSLarkAccess/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=reminder | dark | `IOSLarkAccess/platform-ios__state-reminder.dark.png` |
| platform=ios, state=reminder | light | `IOSLarkAccess/platform-ios__state-reminder.light.png` |
| platform=ios, state=deadline | dark | `IOSLarkAccess/platform-ios__state-deadline.dark.png` |
| platform=ios, state=deadline | light | `IOSLarkAccess/platform-ios__state-deadline.light.png` |
| platform=ios, state=paused | dark | `IOSLarkAccess/platform-ios__state-paused.dark.png` |
| platform=ios, state=paused | light | `IOSLarkAccess/platform-ios__state-paused.light.png` |
| platform=ios, state=checking | dark | `IOSLarkAccess/platform-ios__state-checking.dark.png` |
| platform=ios, state=checking | light | `IOSLarkAccess/platform-ios__state-checking.light.png` |
| platform=ios, state=slow | dark | `IOSLarkAccess/platform-ios__state-slow.dark.png` |
| platform=ios, state=slow | light | `IOSLarkAccess/platform-ios__state-slow.light.png` |
| platform=ios, state=cancelled | dark | `IOSLarkAccess/platform-ios__state-cancelled.dark.png` |
| platform=ios, state=cancelled | light | `IOSLarkAccess/platform-ios__state-cancelled.light.png` |
| platform=ios, state=failed | dark | `IOSLarkAccess/platform-ios__state-failed.dark.png` |
| platform=ios, state=failed | light | `IOSLarkAccess/platform-ios__state-failed.light.png` |
| platform=ios, state=offline | dark | `IOSLarkAccess/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSLarkAccess/platform-ios__state-offline.light.png` |
| platform=ios, state=restored | dark | `IOSLarkAccess/platform-ios__state-restored.dark.png` |
| platform=ios, state=restored | light | `IOSLarkAccess/platform-ios__state-restored.light.png` |
| platform=ios, state=invitation | dark | `IOSLarkAccess/platform-ios__state-invitation.dark.png` |
| platform=ios, state=invitation | light | `IOSLarkAccess/platform-ios__state-invitation.light.png` |
| platform=ios, state=link | dark | `IOSLarkAccess/platform-ios__state-link.dark.png` |
| platform=ios, state=link | light | `IOSLarkAccess/platform-ios__state-link.light.png` |
| platform=ios, state=guest | dark | `IOSLarkAccess/platform-ios__state-guest.dark.png` |
| platform=ios, state=guest | light | `IOSLarkAccess/platform-ios__state-guest.light.png` |
| platform=ios, state=ask | dark | `IOSLarkAccess/platform-ios__state-ask.dark.png` |
| platform=ios, state=ask | light | `IOSLarkAccess/platform-ios__state-ask.light.png` |
| platform=ios, state=verified | dark | `IOSLarkAccess/platform-ios__state-verified.dark.png` |
| platform=ios, state=verified | light | `IOSLarkAccess/platform-ios__state-verified.light.png` |
| platform=ios, state=requesting | dark | `IOSLarkAccess/platform-ios__state-requesting.dark.png` |
| platform=ios, state=requesting | light | `IOSLarkAccess/platform-ios__state-requesting.light.png` |
| platform=ios, state=requested | dark | `IOSLarkAccess/platform-ios__state-requested.dark.png` |
| platform=ios, state=requested | light | `IOSLarkAccess/platform-ios__state-requested.light.png` |
| platform=ios, state=requestFailed | dark | `IOSLarkAccess/platform-ios__state-requestFailed.dark.png` |
| platform=ios, state=requestFailed | light | `IOSLarkAccess/platform-ios__state-requestFailed.light.png` |
| platform=ios, state=automatic | dark | `IOSLarkAccess/platform-ios__state-automatic.dark.png` |
| platform=ios, state=automatic | light | `IOSLarkAccess/platform-ios__state-automatic.light.png` |
| platform=ios, state=joining | dark | `IOSLarkAccess/platform-ios__state-joining.dark.png` |
| platform=ios, state=joining | light | `IOSLarkAccess/platform-ios__state-joining.light.png` |
| platform=ios, state=joined | dark | `IOSLarkAccess/platform-ios__state-joined.dark.png` |
| platform=ios, state=joined | light | `IOSLarkAccess/platform-ios__state-joined.light.png` |
| platform=ios, state=expired | dark | `IOSLarkAccess/platform-ios__state-expired.dark.png` |
| platform=ios, state=expired | light | `IOSLarkAccess/platform-ios__state-expired.light.png` |
| platform=ios, state=wrongCompany | dark | `IOSLarkAccess/platform-ios__state-wrongCompany.dark.png` |
| platform=ios, state=wrongCompany | light | `IOSLarkAccess/platform-ios__state-wrongCompany.light.png` |
| platform=ios, state=removalNotice | dark | `IOSLarkAccess/platform-ios__state-removalNotice.dark.png` |
| platform=ios, state=removalNotice | light | `IOSLarkAccess/platform-ios__state-removalNotice.light.png` |
| platform=ios, state=removed | dark | `IOSLarkAccess/platform-ios__state-removed.dark.png` |
| platform=ios, state=removed | light | `IOSLarkAccess/platform-ios__state-removed.light.png` |
| platform=android, state=reminder | dark | `IOSLarkAccess/platform-android__state-reminder.dark.png` |
| platform=android, state=reminder | light | `IOSLarkAccess/platform-android__state-reminder.light.png` |
| platform=android, state=deadline | dark | `IOSLarkAccess/platform-android__state-deadline.dark.png` |
| platform=android, state=deadline | light | `IOSLarkAccess/platform-android__state-deadline.light.png` |
| platform=android, state=paused | dark | `IOSLarkAccess/platform-android__state-paused.dark.png` |
| platform=android, state=paused | light | `IOSLarkAccess/platform-android__state-paused.light.png` |
| platform=android, state=checking | dark | `IOSLarkAccess/platform-android__state-checking.dark.png` |
| platform=android, state=checking | light | `IOSLarkAccess/platform-android__state-checking.light.png` |
| platform=android, state=slow | dark | `IOSLarkAccess/platform-android__state-slow.dark.png` |
| platform=android, state=slow | light | `IOSLarkAccess/platform-android__state-slow.light.png` |
| platform=android, state=cancelled | dark | `IOSLarkAccess/platform-android__state-cancelled.dark.png` |
| platform=android, state=cancelled | light | `IOSLarkAccess/platform-android__state-cancelled.light.png` |
| platform=android, state=failed | dark | `IOSLarkAccess/platform-android__state-failed.dark.png` |
| platform=android, state=failed | light | `IOSLarkAccess/platform-android__state-failed.light.png` |
| platform=android, state=offline | dark | `IOSLarkAccess/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSLarkAccess/platform-android__state-offline.light.png` |
| platform=android, state=restored | dark | `IOSLarkAccess/platform-android__state-restored.dark.png` |
| platform=android, state=restored | light | `IOSLarkAccess/platform-android__state-restored.light.png` |
| platform=android, state=invitation | dark | `IOSLarkAccess/platform-android__state-invitation.dark.png` |
| platform=android, state=invitation | light | `IOSLarkAccess/platform-android__state-invitation.light.png` |
| platform=android, state=link | dark | `IOSLarkAccess/platform-android__state-link.dark.png` |
| platform=android, state=link | light | `IOSLarkAccess/platform-android__state-link.light.png` |
| platform=android, state=guest | dark | `IOSLarkAccess/platform-android__state-guest.dark.png` |
| platform=android, state=guest | light | `IOSLarkAccess/platform-android__state-guest.light.png` |
| platform=android, state=ask | dark | `IOSLarkAccess/platform-android__state-ask.dark.png` |
| platform=android, state=ask | light | `IOSLarkAccess/platform-android__state-ask.light.png` |
| platform=android, state=verified | dark | `IOSLarkAccess/platform-android__state-verified.dark.png` |
| platform=android, state=verified | light | `IOSLarkAccess/platform-android__state-verified.light.png` |
| platform=android, state=requesting | dark | `IOSLarkAccess/platform-android__state-requesting.dark.png` |
| platform=android, state=requesting | light | `IOSLarkAccess/platform-android__state-requesting.light.png` |
| platform=android, state=requested | dark | `IOSLarkAccess/platform-android__state-requested.dark.png` |
| platform=android, state=requested | light | `IOSLarkAccess/platform-android__state-requested.light.png` |
| platform=android, state=requestFailed | dark | `IOSLarkAccess/platform-android__state-requestFailed.dark.png` |
| platform=android, state=requestFailed | light | `IOSLarkAccess/platform-android__state-requestFailed.light.png` |
| platform=android, state=automatic | dark | `IOSLarkAccess/platform-android__state-automatic.dark.png` |
| platform=android, state=automatic | light | `IOSLarkAccess/platform-android__state-automatic.light.png` |
| platform=android, state=joining | dark | `IOSLarkAccess/platform-android__state-joining.dark.png` |
| platform=android, state=joining | light | `IOSLarkAccess/platform-android__state-joining.light.png` |
| platform=android, state=joined | dark | `IOSLarkAccess/platform-android__state-joined.dark.png` |
| platform=android, state=joined | light | `IOSLarkAccess/platform-android__state-joined.light.png` |
| platform=android, state=expired | dark | `IOSLarkAccess/platform-android__state-expired.dark.png` |
| platform=android, state=expired | light | `IOSLarkAccess/platform-android__state-expired.light.png` |
| platform=android, state=wrongCompany | dark | `IOSLarkAccess/platform-android__state-wrongCompany.dark.png` |
| platform=android, state=wrongCompany | light | `IOSLarkAccess/platform-android__state-wrongCompany.light.png` |
| platform=android, state=removalNotice | dark | `IOSLarkAccess/platform-android__state-removalNotice.dark.png` |
| platform=android, state=removalNotice | light | `IOSLarkAccess/platform-android__state-removalNotice.light.png` |
| platform=android, state=removed | dark | `IOSLarkAccess/platform-android__state-removed.dark.png` |
| platform=android, state=removed | light | `IOSLarkAccess/platform-android__state-removed.light.png` |

## Shared components

- **DeskLarkAccess** (theme={{theme}}, platform={{platform}}, state={{state}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskLarkAccess**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
