<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Bot settings · Chat apps (WebBotChatApps)

- Source: [WebBotChatApps.dc.html](../WebBotChatApps.dc.html)
- Source hash: `sha256:802f8d4a326c8e5e`
- Page title: Web · Bot settings · Chat apps
- Group: Desktop / Web
- Preview size: 1080 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting / connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline / access / canRead / answerOnly / model / remove / removed / long / larkCreate / larkCopied / larkChecking / larkRefused / larkUnreachable / larkFinish / larkMissing / larkUnread / larkPermissions / larkAdmin / larkReady / larkPair / larkPaired / lark / larkUnfinished / larkWaiting / larkUnpaired / larkConnecting / larkSlow / larkNeeded / larkReplace / larkRejected / larkDisabled / larkMention / larkOffline / larkAccess / larkRemove / larkRemoved | "connected" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting | web | not-started | 1 |
| view=connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline | web | not-started | 0 |
| view=access / canRead / answerOnly / model / remove / removed / long | web | not-started | 2 |
| view=larkCreate / larkCopied / larkChecking / larkRefused / larkUnreachable / larkFinish / larkMissing / larkUnread / larkPermissions / larkAdmin / larkReady / larkPair / larkPaired | web | implemented | 0 |
| view=lark / larkUnfinished / larkWaiting / larkUnpaired / larkConnecting / larkSlow / larkNeeded / larkReplace / larkRejected / larkDisabled / larkMention / larkOffline / larkAccess / larkRemove / larkRemoved | web | partial | 1 |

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
| view=larkCreate | dark | `WebBotChatApps/view-larkCreate.dark.png` |
| view=larkCreate | light | `WebBotChatApps/view-larkCreate.light.png` |
| view=larkCopied | dark | `WebBotChatApps/view-larkCopied.dark.png` |
| view=larkCopied | light | `WebBotChatApps/view-larkCopied.light.png` |
| view=larkChecking | dark | `WebBotChatApps/view-larkChecking.dark.png` |
| view=larkChecking | light | `WebBotChatApps/view-larkChecking.light.png` |
| view=larkRefused | dark | `WebBotChatApps/view-larkRefused.dark.png` |
| view=larkRefused | light | `WebBotChatApps/view-larkRefused.light.png` |
| view=larkUnreachable | dark | `WebBotChatApps/view-larkUnreachable.dark.png` |
| view=larkUnreachable | light | `WebBotChatApps/view-larkUnreachable.light.png` |
| view=larkFinish | dark | `WebBotChatApps/view-larkFinish.dark.png` |
| view=larkFinish | light | `WebBotChatApps/view-larkFinish.light.png` |
| view=larkMissing | dark | `WebBotChatApps/view-larkMissing.dark.png` |
| view=larkMissing | light | `WebBotChatApps/view-larkMissing.light.png` |
| view=larkUnread | dark | `WebBotChatApps/view-larkUnread.dark.png` |
| view=larkUnread | light | `WebBotChatApps/view-larkUnread.light.png` |
| view=larkPermissions | dark | `WebBotChatApps/view-larkPermissions.dark.png` |
| view=larkPermissions | light | `WebBotChatApps/view-larkPermissions.light.png` |
| view=larkAdmin | dark | `WebBotChatApps/view-larkAdmin.dark.png` |
| view=larkAdmin | light | `WebBotChatApps/view-larkAdmin.light.png` |
| view=larkReady | dark | `WebBotChatApps/view-larkReady.dark.png` |
| view=larkReady | light | `WebBotChatApps/view-larkReady.light.png` |
| view=larkPair | dark | `WebBotChatApps/view-larkPair.dark.png` |
| view=larkPair | light | `WebBotChatApps/view-larkPair.light.png` |
| view=larkPaired | dark | `WebBotChatApps/view-larkPaired.dark.png` |
| view=larkPaired | light | `WebBotChatApps/view-larkPaired.light.png` |
| view=lark | dark | `WebBotChatApps/view-lark.dark.png` |
| view=lark | light | `WebBotChatApps/view-lark.light.png` |
| view=larkUnfinished | dark | `WebBotChatApps/view-larkUnfinished.dark.png` |
| view=larkUnfinished | light | `WebBotChatApps/view-larkUnfinished.light.png` |
| view=larkWaiting | dark | `WebBotChatApps/view-larkWaiting.dark.png` |
| view=larkWaiting | light | `WebBotChatApps/view-larkWaiting.light.png` |
| view=larkUnpaired | dark | `WebBotChatApps/view-larkUnpaired.dark.png` |
| view=larkUnpaired | light | `WebBotChatApps/view-larkUnpaired.light.png` |
| view=larkConnecting | dark | `WebBotChatApps/view-larkConnecting.dark.png` |
| view=larkConnecting | light | `WebBotChatApps/view-larkConnecting.light.png` |
| view=larkSlow | dark | `WebBotChatApps/view-larkSlow.dark.png` |
| view=larkSlow | light | `WebBotChatApps/view-larkSlow.light.png` |
| view=larkNeeded | dark | `WebBotChatApps/view-larkNeeded.dark.png` |
| view=larkNeeded | light | `WebBotChatApps/view-larkNeeded.light.png` |
| view=larkReplace | dark | `WebBotChatApps/view-larkReplace.dark.png` |
| view=larkReplace | light | `WebBotChatApps/view-larkReplace.light.png` |
| view=larkRejected | dark | `WebBotChatApps/view-larkRejected.dark.png` |
| view=larkRejected | light | `WebBotChatApps/view-larkRejected.light.png` |
| view=larkDisabled | dark | `WebBotChatApps/view-larkDisabled.dark.png` |
| view=larkDisabled | light | `WebBotChatApps/view-larkDisabled.light.png` |
| view=larkMention | dark | `WebBotChatApps/view-larkMention.dark.png` |
| view=larkMention | light | `WebBotChatApps/view-larkMention.light.png` |
| view=larkOffline | dark | `WebBotChatApps/view-larkOffline.dark.png` |
| view=larkOffline | light | `WebBotChatApps/view-larkOffline.light.png` |
| view=larkAccess | dark | `WebBotChatApps/view-larkAccess.dark.png` |
| view=larkAccess | light | `WebBotChatApps/view-larkAccess.light.png` |
| view=larkRemove | dark | `WebBotChatApps/view-larkRemove.dark.png` |
| view=larkRemove | light | `WebBotChatApps/view-larkRemove.light.png` |
| view=larkRemoved | dark | `WebBotChatApps/view-larkRemoved.dark.png` |
| view=larkRemoved | light | `WebBotChatApps/view-larkRemoved.light.png` |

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
