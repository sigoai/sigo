<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Bot settings · Chat apps (WebBotChatApps)

- Source: [WebBotChatApps.dc.html](../WebBotChatApps.dc.html)
- Source hash: `sha256:61d669e33d1bea9d`
- Page title: Web · Bot settings · Chat apps
- Group: Desktop / Web
- Preview size: 1080 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting / connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline / access / canRead / answerOnly / model / remove / removed / long | "connected" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting | web | not-started | 1 |
| view=connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline | web | not-started | 0 |
| view=access / canRead / answerOnly / model / remove / removed / long | web | not-started | 2 |

State screenshots (run `pnpm design:render WebBotChatApps` into `docs/design/export/WebBotChatApps/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=connected | dark | `WebBotChatApps/view-connected.dark.png` |
| view=connected | light | `WebBotChatApps/view-connected.light.png` |
| view=empty | dark | `WebBotChatApps/view-empty.dark.png` |
| view=empty | light | `WebBotChatApps/view-empty.light.png` |
| view=choose | dark | `WebBotChatApps/view-choose.dark.png` |
| view=choose | light | `WebBotChatApps/view-choose.light.png` |
| view=token | dark | `WebBotChatApps/view-token.dark.png` |
| view=token | light | `WebBotChatApps/view-token.light.png` |
| view=checking | dark | `WebBotChatApps/view-checking.dark.png` |
| view=checking | light | `WebBotChatApps/view-checking.light.png` |
| view=invalid | dark | `WebBotChatApps/view-invalid.dark.png` |
| view=invalid | light | `WebBotChatApps/view-invalid.light.png` |
| view=replace | dark | `WebBotChatApps/view-replace.dark.png` |
| view=replace | light | `WebBotChatApps/view-replace.light.png` |
| view=offlineToken | dark | `WebBotChatApps/view-offlineToken.dark.png` |
| view=offlineToken | light | `WebBotChatApps/view-offlineToken.light.png` |
| view=pair | dark | `WebBotChatApps/view-pair.dark.png` |
| view=pair | light | `WebBotChatApps/view-pair.light.png` |
| view=expired | dark | `WebBotChatApps/view-expired.dark.png` |
| view=expired | light | `WebBotChatApps/view-expired.light.png` |
| view=paired | dark | `WebBotChatApps/view-paired.dark.png` |
| view=paired | light | `WebBotChatApps/view-paired.light.png` |
| view=waiting | dark | `WebBotChatApps/view-waiting.dark.png` |
| view=waiting | light | `WebBotChatApps/view-waiting.light.png` |
| view=connecting | dark | `WebBotChatApps/view-connecting.dark.png` |
| view=connecting | light | `WebBotChatApps/view-connecting.light.png` |
| view=slow | dark | `WebBotChatApps/view-slow.dark.png` |
| view=slow | light | `WebBotChatApps/view-slow.light.png` |
| view=unpaired | dark | `WebBotChatApps/view-unpaired.dark.png` |
| view=unpaired | light | `WebBotChatApps/view-unpaired.light.png` |
| view=needed | dark | `WebBotChatApps/view-needed.dark.png` |
| view=needed | light | `WebBotChatApps/view-needed.light.png` |
| view=rejected | dark | `WebBotChatApps/view-rejected.dark.png` |
| view=rejected | light | `WebBotChatApps/view-rejected.light.png` |
| view=webhook | dark | `WebBotChatApps/view-webhook.dark.png` |
| view=webhook | light | `WebBotChatApps/view-webhook.light.png` |
| view=useHere | dark | `WebBotChatApps/view-useHere.dark.png` |
| view=useHere | light | `WebBotChatApps/view-useHere.light.png` |
| view=polling | dark | `WebBotChatApps/view-polling.dark.png` |
| view=polling | light | `WebBotChatApps/view-polling.light.png` |
| view=offline | dark | `WebBotChatApps/view-offline.dark.png` |
| view=offline | light | `WebBotChatApps/view-offline.light.png` |
| view=access | dark | `WebBotChatApps/view-access.dark.png` |
| view=access | light | `WebBotChatApps/view-access.light.png` |
| view=canRead | dark | `WebBotChatApps/view-canRead.dark.png` |
| view=canRead | light | `WebBotChatApps/view-canRead.light.png` |
| view=answerOnly | dark | `WebBotChatApps/view-answerOnly.dark.png` |
| view=answerOnly | light | `WebBotChatApps/view-answerOnly.light.png` |
| view=model | dark | `WebBotChatApps/view-model.dark.png` |
| view=model | light | `WebBotChatApps/view-model.light.png` |
| view=remove | dark | `WebBotChatApps/view-remove.dark.png` |
| view=remove | light | `WebBotChatApps/view-remove.light.png` |
| view=removed | dark | `WebBotChatApps/view-removed.dark.png` |
| view=removed | light | `WebBotChatApps/view-removed.light.png` |
| view=long | dark | `WebBotChatApps/view-long.dark.png` |
| view=long | light | `WebBotChatApps/view-long.light.png` |

## Shared components

- **DeskBotChatApps** (theme={{theme}}, platform=web, view={{view}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskBotChatApps**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
