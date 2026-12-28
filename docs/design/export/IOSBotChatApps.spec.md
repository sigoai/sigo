<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bot settings · Chat apps (IOSBotChatApps)

- Source: [IOSBotChatApps.dc.html](../IOSBotChatApps.dc.html)
- Source hash: `sha256:1b76fe850826b1e6`
- Page title: iOS · Bot settings · Chat apps
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `view` | enum | connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting / connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline / access / canRead / answerOnly / model / remove / removed / long | "connected" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, view=connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting | ios | not-started | 1 |
| platform=ios, view=connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline | ios | not-started | 0 |
| platform=ios, view=access / canRead / answerOnly / model / remove / removed / long | ios | not-started | 2 |
| platform=android, view=connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting | android | not-started | 1 |
| platform=android, view=connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline | android | not-started | 0 |
| platform=android, view=access / canRead / answerOnly / model / remove / removed / long | android | not-started | 2 |

State screenshots (run `pnpm design:render IOSBotChatApps` into `docs/design/export/IOSBotChatApps/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, view=connected | dark | `IOSBotChatApps/platform-ios__view-connected.dark.png` |
| platform=ios, view=connected | light | `IOSBotChatApps/platform-ios__view-connected.light.png` |
| platform=ios, view=empty | dark | `IOSBotChatApps/platform-ios__view-empty.dark.png` |
| platform=ios, view=empty | light | `IOSBotChatApps/platform-ios__view-empty.light.png` |
| platform=ios, view=choose | dark | `IOSBotChatApps/platform-ios__view-choose.dark.png` |
| platform=ios, view=choose | light | `IOSBotChatApps/platform-ios__view-choose.light.png` |
| platform=ios, view=token | dark | `IOSBotChatApps/platform-ios__view-token.dark.png` |
| platform=ios, view=token | light | `IOSBotChatApps/platform-ios__view-token.light.png` |
| platform=ios, view=checking | dark | `IOSBotChatApps/platform-ios__view-checking.dark.png` |
| platform=ios, view=checking | light | `IOSBotChatApps/platform-ios__view-checking.light.png` |
| platform=ios, view=invalid | dark | `IOSBotChatApps/platform-ios__view-invalid.dark.png` |
| platform=ios, view=invalid | light | `IOSBotChatApps/platform-ios__view-invalid.light.png` |
| platform=ios, view=replace | dark | `IOSBotChatApps/platform-ios__view-replace.dark.png` |
| platform=ios, view=replace | light | `IOSBotChatApps/platform-ios__view-replace.light.png` |
| platform=ios, view=offlineToken | dark | `IOSBotChatApps/platform-ios__view-offlineToken.dark.png` |
| platform=ios, view=offlineToken | light | `IOSBotChatApps/platform-ios__view-offlineToken.light.png` |
| platform=ios, view=pair | dark | `IOSBotChatApps/platform-ios__view-pair.dark.png` |
| platform=ios, view=pair | light | `IOSBotChatApps/platform-ios__view-pair.light.png` |
| platform=ios, view=expired | dark | `IOSBotChatApps/platform-ios__view-expired.dark.png` |
| platform=ios, view=expired | light | `IOSBotChatApps/platform-ios__view-expired.light.png` |
| platform=ios, view=paired | dark | `IOSBotChatApps/platform-ios__view-paired.dark.png` |
| platform=ios, view=paired | light | `IOSBotChatApps/platform-ios__view-paired.light.png` |
| platform=ios, view=waiting | dark | `IOSBotChatApps/platform-ios__view-waiting.dark.png` |
| platform=ios, view=waiting | light | `IOSBotChatApps/platform-ios__view-waiting.light.png` |
| platform=ios, view=connecting | dark | `IOSBotChatApps/platform-ios__view-connecting.dark.png` |
| platform=ios, view=connecting | light | `IOSBotChatApps/platform-ios__view-connecting.light.png` |
| platform=ios, view=slow | dark | `IOSBotChatApps/platform-ios__view-slow.dark.png` |
| platform=ios, view=slow | light | `IOSBotChatApps/platform-ios__view-slow.light.png` |
| platform=ios, view=unpaired | dark | `IOSBotChatApps/platform-ios__view-unpaired.dark.png` |
| platform=ios, view=unpaired | light | `IOSBotChatApps/platform-ios__view-unpaired.light.png` |
| platform=ios, view=needed | dark | `IOSBotChatApps/platform-ios__view-needed.dark.png` |
| platform=ios, view=needed | light | `IOSBotChatApps/platform-ios__view-needed.light.png` |
| platform=ios, view=rejected | dark | `IOSBotChatApps/platform-ios__view-rejected.dark.png` |
| platform=ios, view=rejected | light | `IOSBotChatApps/platform-ios__view-rejected.light.png` |
| platform=ios, view=webhook | dark | `IOSBotChatApps/platform-ios__view-webhook.dark.png` |
| platform=ios, view=webhook | light | `IOSBotChatApps/platform-ios__view-webhook.light.png` |
| platform=ios, view=useHere | dark | `IOSBotChatApps/platform-ios__view-useHere.dark.png` |
| platform=ios, view=useHere | light | `IOSBotChatApps/platform-ios__view-useHere.light.png` |
| platform=ios, view=polling | dark | `IOSBotChatApps/platform-ios__view-polling.dark.png` |
| platform=ios, view=polling | light | `IOSBotChatApps/platform-ios__view-polling.light.png` |
| platform=ios, view=offline | dark | `IOSBotChatApps/platform-ios__view-offline.dark.png` |
| platform=ios, view=offline | light | `IOSBotChatApps/platform-ios__view-offline.light.png` |
| platform=ios, view=access | dark | `IOSBotChatApps/platform-ios__view-access.dark.png` |
| platform=ios, view=access | light | `IOSBotChatApps/platform-ios__view-access.light.png` |
| platform=ios, view=canRead | dark | `IOSBotChatApps/platform-ios__view-canRead.dark.png` |
| platform=ios, view=canRead | light | `IOSBotChatApps/platform-ios__view-canRead.light.png` |
| platform=ios, view=answerOnly | dark | `IOSBotChatApps/platform-ios__view-answerOnly.dark.png` |
| platform=ios, view=answerOnly | light | `IOSBotChatApps/platform-ios__view-answerOnly.light.png` |
| platform=ios, view=model | dark | `IOSBotChatApps/platform-ios__view-model.dark.png` |
| platform=ios, view=model | light | `IOSBotChatApps/platform-ios__view-model.light.png` |
| platform=ios, view=remove | dark | `IOSBotChatApps/platform-ios__view-remove.dark.png` |
| platform=ios, view=remove | light | `IOSBotChatApps/platform-ios__view-remove.light.png` |
| platform=ios, view=removed | dark | `IOSBotChatApps/platform-ios__view-removed.dark.png` |
| platform=ios, view=removed | light | `IOSBotChatApps/platform-ios__view-removed.light.png` |
| platform=ios, view=long | dark | `IOSBotChatApps/platform-ios__view-long.dark.png` |
| platform=ios, view=long | light | `IOSBotChatApps/platform-ios__view-long.light.png` |
| platform=android, view=connected | dark | `IOSBotChatApps/platform-android__view-connected.dark.png` |
| platform=android, view=connected | light | `IOSBotChatApps/platform-android__view-connected.light.png` |
| platform=android, view=empty | dark | `IOSBotChatApps/platform-android__view-empty.dark.png` |
| platform=android, view=empty | light | `IOSBotChatApps/platform-android__view-empty.light.png` |
| platform=android, view=choose | dark | `IOSBotChatApps/platform-android__view-choose.dark.png` |
| platform=android, view=choose | light | `IOSBotChatApps/platform-android__view-choose.light.png` |
| platform=android, view=token | dark | `IOSBotChatApps/platform-android__view-token.dark.png` |
| platform=android, view=token | light | `IOSBotChatApps/platform-android__view-token.light.png` |
| platform=android, view=checking | dark | `IOSBotChatApps/platform-android__view-checking.dark.png` |
| platform=android, view=checking | light | `IOSBotChatApps/platform-android__view-checking.light.png` |
| platform=android, view=invalid | dark | `IOSBotChatApps/platform-android__view-invalid.dark.png` |
| platform=android, view=invalid | light | `IOSBotChatApps/platform-android__view-invalid.light.png` |
| platform=android, view=replace | dark | `IOSBotChatApps/platform-android__view-replace.dark.png` |
| platform=android, view=replace | light | `IOSBotChatApps/platform-android__view-replace.light.png` |
| platform=android, view=offlineToken | dark | `IOSBotChatApps/platform-android__view-offlineToken.dark.png` |
| platform=android, view=offlineToken | light | `IOSBotChatApps/platform-android__view-offlineToken.light.png` |
| platform=android, view=pair | dark | `IOSBotChatApps/platform-android__view-pair.dark.png` |
| platform=android, view=pair | light | `IOSBotChatApps/platform-android__view-pair.light.png` |
| platform=android, view=expired | dark | `IOSBotChatApps/platform-android__view-expired.dark.png` |
| platform=android, view=expired | light | `IOSBotChatApps/platform-android__view-expired.light.png` |
| platform=android, view=paired | dark | `IOSBotChatApps/platform-android__view-paired.dark.png` |
| platform=android, view=paired | light | `IOSBotChatApps/platform-android__view-paired.light.png` |
| platform=android, view=waiting | dark | `IOSBotChatApps/platform-android__view-waiting.dark.png` |
| platform=android, view=waiting | light | `IOSBotChatApps/platform-android__view-waiting.light.png` |
| platform=android, view=connecting | dark | `IOSBotChatApps/platform-android__view-connecting.dark.png` |
| platform=android, view=connecting | light | `IOSBotChatApps/platform-android__view-connecting.light.png` |
| platform=android, view=slow | dark | `IOSBotChatApps/platform-android__view-slow.dark.png` |
| platform=android, view=slow | light | `IOSBotChatApps/platform-android__view-slow.light.png` |
| platform=android, view=unpaired | dark | `IOSBotChatApps/platform-android__view-unpaired.dark.png` |
| platform=android, view=unpaired | light | `IOSBotChatApps/platform-android__view-unpaired.light.png` |
| platform=android, view=needed | dark | `IOSBotChatApps/platform-android__view-needed.dark.png` |
| platform=android, view=needed | light | `IOSBotChatApps/platform-android__view-needed.light.png` |
| platform=android, view=rejected | dark | `IOSBotChatApps/platform-android__view-rejected.dark.png` |
| platform=android, view=rejected | light | `IOSBotChatApps/platform-android__view-rejected.light.png` |
| platform=android, view=webhook | dark | `IOSBotChatApps/platform-android__view-webhook.dark.png` |
| platform=android, view=webhook | light | `IOSBotChatApps/platform-android__view-webhook.light.png` |
| platform=android, view=useHere | dark | `IOSBotChatApps/platform-android__view-useHere.dark.png` |
| platform=android, view=useHere | light | `IOSBotChatApps/platform-android__view-useHere.light.png` |
| platform=android, view=polling | dark | `IOSBotChatApps/platform-android__view-polling.dark.png` |
| platform=android, view=polling | light | `IOSBotChatApps/platform-android__view-polling.light.png` |
| platform=android, view=offline | dark | `IOSBotChatApps/platform-android__view-offline.dark.png` |
| platform=android, view=offline | light | `IOSBotChatApps/platform-android__view-offline.light.png` |
| platform=android, view=access | dark | `IOSBotChatApps/platform-android__view-access.dark.png` |
| platform=android, view=access | light | `IOSBotChatApps/platform-android__view-access.light.png` |
| platform=android, view=canRead | dark | `IOSBotChatApps/platform-android__view-canRead.dark.png` |
| platform=android, view=canRead | light | `IOSBotChatApps/platform-android__view-canRead.light.png` |
| platform=android, view=answerOnly | dark | `IOSBotChatApps/platform-android__view-answerOnly.dark.png` |
| platform=android, view=answerOnly | light | `IOSBotChatApps/platform-android__view-answerOnly.light.png` |
| platform=android, view=model | dark | `IOSBotChatApps/platform-android__view-model.dark.png` |
| platform=android, view=model | light | `IOSBotChatApps/platform-android__view-model.light.png` |
| platform=android, view=remove | dark | `IOSBotChatApps/platform-android__view-remove.dark.png` |
| platform=android, view=remove | light | `IOSBotChatApps/platform-android__view-remove.light.png` |
| platform=android, view=removed | dark | `IOSBotChatApps/platform-android__view-removed.dark.png` |
| platform=android, view=removed | light | `IOSBotChatApps/platform-android__view-removed.light.png` |
| platform=android, view=long | dark | `IOSBotChatApps/platform-android__view-long.dark.png` |
| platform=android, view=long | light | `IOSBotChatApps/platform-android__view-long.light.png` |

## Shared components

- **DeskBotChatApps** (theme={{theme}}, platform={{platform}}, view={{view}})

## Token

`--danger`, `--fg-muted`, `--fill-regular`, `--fill-strong`, `--radius-capsule`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskBotChatApps**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
