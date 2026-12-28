<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bot settings · Chat apps (IOSBotChatApps)

- Source: [IOSBotChatApps.dc.html](../IOSBotChatApps.dc.html)
- Source hash: `sha256:cf4b13b3a55348cb`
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
| `view` | enum | connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting / connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline / access / canRead / answerOnly / model / remove / removed / long / larkCreate / larkCopied / larkChecking / larkRefused / larkUnreachable / larkFinish / larkMissing / larkUnread / larkPermissions / larkAdmin / larkReady / larkPair / larkPaired / lark / larkUnfinished / larkWaiting / larkUnpaired / larkConnecting / larkSlow / larkNeeded / larkReplace / larkRejected / larkDisabled / larkMention / larkOffline / larkAccess / larkRemove / larkRemoved | "connected" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, view=connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting | ios | not-started | 1 |
| platform=ios, view=connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline | ios | not-started | 0 |
| platform=ios, view=access / canRead / answerOnly / model / remove / removed / long | ios | not-started | 2 |
| platform=ios, view=larkCreate / larkCopied / larkChecking / larkRefused / larkUnreachable / larkFinish / larkMissing / larkUnread / larkPermissions / larkAdmin / larkReady / larkPair / larkPaired | ios | not-started | 0 |
| platform=ios, view=lark / larkUnfinished / larkWaiting / larkUnpaired / larkConnecting / larkSlow / larkNeeded / larkReplace / larkRejected / larkDisabled / larkMention / larkOffline / larkAccess / larkRemove / larkRemoved | ios | not-started | 0 |
| platform=android, view=connected / empty / choose / token / checking / invalid / replace / offlineToken / pair / expired / paired / waiting | android | not-started | 1 |
| platform=android, view=connecting / slow / unpaired / needed / rejected / webhook / useHere / polling / offline | android | not-started | 0 |
| platform=android, view=access / canRead / answerOnly / model / remove / removed / long | android | not-started | 2 |
| platform=android, view=larkCreate / larkCopied / larkChecking / larkRefused / larkUnreachable / larkFinish / larkMissing / larkUnread / larkPermissions / larkAdmin / larkReady / larkPair / larkPaired | android | not-started | 0 |
| platform=android, view=lark / larkUnfinished / larkWaiting / larkUnpaired / larkConnecting / larkSlow / larkNeeded / larkReplace / larkRejected / larkDisabled / larkMention / larkOffline / larkAccess / larkRemove / larkRemoved | android | not-started | 0 |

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
| platform=ios, view=larkCreate | dark | `IOSBotChatApps/platform-ios__view-larkCreate.dark.png` |
| platform=ios, view=larkCreate | light | `IOSBotChatApps/platform-ios__view-larkCreate.light.png` |
| platform=ios, view=larkCopied | dark | `IOSBotChatApps/platform-ios__view-larkCopied.dark.png` |
| platform=ios, view=larkCopied | light | `IOSBotChatApps/platform-ios__view-larkCopied.light.png` |
| platform=ios, view=larkChecking | dark | `IOSBotChatApps/platform-ios__view-larkChecking.dark.png` |
| platform=ios, view=larkChecking | light | `IOSBotChatApps/platform-ios__view-larkChecking.light.png` |
| platform=ios, view=larkRefused | dark | `IOSBotChatApps/platform-ios__view-larkRefused.dark.png` |
| platform=ios, view=larkRefused | light | `IOSBotChatApps/platform-ios__view-larkRefused.light.png` |
| platform=ios, view=larkUnreachable | dark | `IOSBotChatApps/platform-ios__view-larkUnreachable.dark.png` |
| platform=ios, view=larkUnreachable | light | `IOSBotChatApps/platform-ios__view-larkUnreachable.light.png` |
| platform=ios, view=larkFinish | dark | `IOSBotChatApps/platform-ios__view-larkFinish.dark.png` |
| platform=ios, view=larkFinish | light | `IOSBotChatApps/platform-ios__view-larkFinish.light.png` |
| platform=ios, view=larkMissing | dark | `IOSBotChatApps/platform-ios__view-larkMissing.dark.png` |
| platform=ios, view=larkMissing | light | `IOSBotChatApps/platform-ios__view-larkMissing.light.png` |
| platform=ios, view=larkUnread | dark | `IOSBotChatApps/platform-ios__view-larkUnread.dark.png` |
| platform=ios, view=larkUnread | light | `IOSBotChatApps/platform-ios__view-larkUnread.light.png` |
| platform=ios, view=larkPermissions | dark | `IOSBotChatApps/platform-ios__view-larkPermissions.dark.png` |
| platform=ios, view=larkPermissions | light | `IOSBotChatApps/platform-ios__view-larkPermissions.light.png` |
| platform=ios, view=larkAdmin | dark | `IOSBotChatApps/platform-ios__view-larkAdmin.dark.png` |
| platform=ios, view=larkAdmin | light | `IOSBotChatApps/platform-ios__view-larkAdmin.light.png` |
| platform=ios, view=larkReady | dark | `IOSBotChatApps/platform-ios__view-larkReady.dark.png` |
| platform=ios, view=larkReady | light | `IOSBotChatApps/platform-ios__view-larkReady.light.png` |
| platform=ios, view=larkPair | dark | `IOSBotChatApps/platform-ios__view-larkPair.dark.png` |
| platform=ios, view=larkPair | light | `IOSBotChatApps/platform-ios__view-larkPair.light.png` |
| platform=ios, view=larkPaired | dark | `IOSBotChatApps/platform-ios__view-larkPaired.dark.png` |
| platform=ios, view=larkPaired | light | `IOSBotChatApps/platform-ios__view-larkPaired.light.png` |
| platform=ios, view=lark | dark | `IOSBotChatApps/platform-ios__view-lark.dark.png` |
| platform=ios, view=lark | light | `IOSBotChatApps/platform-ios__view-lark.light.png` |
| platform=ios, view=larkUnfinished | dark | `IOSBotChatApps/platform-ios__view-larkUnfinished.dark.png` |
| platform=ios, view=larkUnfinished | light | `IOSBotChatApps/platform-ios__view-larkUnfinished.light.png` |
| platform=ios, view=larkWaiting | dark | `IOSBotChatApps/platform-ios__view-larkWaiting.dark.png` |
| platform=ios, view=larkWaiting | light | `IOSBotChatApps/platform-ios__view-larkWaiting.light.png` |
| platform=ios, view=larkUnpaired | dark | `IOSBotChatApps/platform-ios__view-larkUnpaired.dark.png` |
| platform=ios, view=larkUnpaired | light | `IOSBotChatApps/platform-ios__view-larkUnpaired.light.png` |
| platform=ios, view=larkConnecting | dark | `IOSBotChatApps/platform-ios__view-larkConnecting.dark.png` |
| platform=ios, view=larkConnecting | light | `IOSBotChatApps/platform-ios__view-larkConnecting.light.png` |
| platform=ios, view=larkSlow | dark | `IOSBotChatApps/platform-ios__view-larkSlow.dark.png` |
| platform=ios, view=larkSlow | light | `IOSBotChatApps/platform-ios__view-larkSlow.light.png` |
| platform=ios, view=larkNeeded | dark | `IOSBotChatApps/platform-ios__view-larkNeeded.dark.png` |
| platform=ios, view=larkNeeded | light | `IOSBotChatApps/platform-ios__view-larkNeeded.light.png` |
| platform=ios, view=larkReplace | dark | `IOSBotChatApps/platform-ios__view-larkReplace.dark.png` |
| platform=ios, view=larkReplace | light | `IOSBotChatApps/platform-ios__view-larkReplace.light.png` |
| platform=ios, view=larkRejected | dark | `IOSBotChatApps/platform-ios__view-larkRejected.dark.png` |
| platform=ios, view=larkRejected | light | `IOSBotChatApps/platform-ios__view-larkRejected.light.png` |
| platform=ios, view=larkDisabled | dark | `IOSBotChatApps/platform-ios__view-larkDisabled.dark.png` |
| platform=ios, view=larkDisabled | light | `IOSBotChatApps/platform-ios__view-larkDisabled.light.png` |
| platform=ios, view=larkMention | dark | `IOSBotChatApps/platform-ios__view-larkMention.dark.png` |
| platform=ios, view=larkMention | light | `IOSBotChatApps/platform-ios__view-larkMention.light.png` |
| platform=ios, view=larkOffline | dark | `IOSBotChatApps/platform-ios__view-larkOffline.dark.png` |
| platform=ios, view=larkOffline | light | `IOSBotChatApps/platform-ios__view-larkOffline.light.png` |
| platform=ios, view=larkAccess | dark | `IOSBotChatApps/platform-ios__view-larkAccess.dark.png` |
| platform=ios, view=larkAccess | light | `IOSBotChatApps/platform-ios__view-larkAccess.light.png` |
| platform=ios, view=larkRemove | dark | `IOSBotChatApps/platform-ios__view-larkRemove.dark.png` |
| platform=ios, view=larkRemove | light | `IOSBotChatApps/platform-ios__view-larkRemove.light.png` |
| platform=ios, view=larkRemoved | dark | `IOSBotChatApps/platform-ios__view-larkRemoved.dark.png` |
| platform=ios, view=larkRemoved | light | `IOSBotChatApps/platform-ios__view-larkRemoved.light.png` |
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
| platform=android, view=larkCreate | dark | `IOSBotChatApps/platform-android__view-larkCreate.dark.png` |
| platform=android, view=larkCreate | light | `IOSBotChatApps/platform-android__view-larkCreate.light.png` |
| platform=android, view=larkCopied | dark | `IOSBotChatApps/platform-android__view-larkCopied.dark.png` |
| platform=android, view=larkCopied | light | `IOSBotChatApps/platform-android__view-larkCopied.light.png` |
| platform=android, view=larkChecking | dark | `IOSBotChatApps/platform-android__view-larkChecking.dark.png` |
| platform=android, view=larkChecking | light | `IOSBotChatApps/platform-android__view-larkChecking.light.png` |
| platform=android, view=larkRefused | dark | `IOSBotChatApps/platform-android__view-larkRefused.dark.png` |
| platform=android, view=larkRefused | light | `IOSBotChatApps/platform-android__view-larkRefused.light.png` |
| platform=android, view=larkUnreachable | dark | `IOSBotChatApps/platform-android__view-larkUnreachable.dark.png` |
| platform=android, view=larkUnreachable | light | `IOSBotChatApps/platform-android__view-larkUnreachable.light.png` |
| platform=android, view=larkFinish | dark | `IOSBotChatApps/platform-android__view-larkFinish.dark.png` |
| platform=android, view=larkFinish | light | `IOSBotChatApps/platform-android__view-larkFinish.light.png` |
| platform=android, view=larkMissing | dark | `IOSBotChatApps/platform-android__view-larkMissing.dark.png` |
| platform=android, view=larkMissing | light | `IOSBotChatApps/platform-android__view-larkMissing.light.png` |
| platform=android, view=larkUnread | dark | `IOSBotChatApps/platform-android__view-larkUnread.dark.png` |
| platform=android, view=larkUnread | light | `IOSBotChatApps/platform-android__view-larkUnread.light.png` |
| platform=android, view=larkPermissions | dark | `IOSBotChatApps/platform-android__view-larkPermissions.dark.png` |
| platform=android, view=larkPermissions | light | `IOSBotChatApps/platform-android__view-larkPermissions.light.png` |
| platform=android, view=larkAdmin | dark | `IOSBotChatApps/platform-android__view-larkAdmin.dark.png` |
| platform=android, view=larkAdmin | light | `IOSBotChatApps/platform-android__view-larkAdmin.light.png` |
| platform=android, view=larkReady | dark | `IOSBotChatApps/platform-android__view-larkReady.dark.png` |
| platform=android, view=larkReady | light | `IOSBotChatApps/platform-android__view-larkReady.light.png` |
| platform=android, view=larkPair | dark | `IOSBotChatApps/platform-android__view-larkPair.dark.png` |
| platform=android, view=larkPair | light | `IOSBotChatApps/platform-android__view-larkPair.light.png` |
| platform=android, view=larkPaired | dark | `IOSBotChatApps/platform-android__view-larkPaired.dark.png` |
| platform=android, view=larkPaired | light | `IOSBotChatApps/platform-android__view-larkPaired.light.png` |
| platform=android, view=lark | dark | `IOSBotChatApps/platform-android__view-lark.dark.png` |
| platform=android, view=lark | light | `IOSBotChatApps/platform-android__view-lark.light.png` |
| platform=android, view=larkUnfinished | dark | `IOSBotChatApps/platform-android__view-larkUnfinished.dark.png` |
| platform=android, view=larkUnfinished | light | `IOSBotChatApps/platform-android__view-larkUnfinished.light.png` |
| platform=android, view=larkWaiting | dark | `IOSBotChatApps/platform-android__view-larkWaiting.dark.png` |
| platform=android, view=larkWaiting | light | `IOSBotChatApps/platform-android__view-larkWaiting.light.png` |
| platform=android, view=larkUnpaired | dark | `IOSBotChatApps/platform-android__view-larkUnpaired.dark.png` |
| platform=android, view=larkUnpaired | light | `IOSBotChatApps/platform-android__view-larkUnpaired.light.png` |
| platform=android, view=larkConnecting | dark | `IOSBotChatApps/platform-android__view-larkConnecting.dark.png` |
| platform=android, view=larkConnecting | light | `IOSBotChatApps/platform-android__view-larkConnecting.light.png` |
| platform=android, view=larkSlow | dark | `IOSBotChatApps/platform-android__view-larkSlow.dark.png` |
| platform=android, view=larkSlow | light | `IOSBotChatApps/platform-android__view-larkSlow.light.png` |
| platform=android, view=larkNeeded | dark | `IOSBotChatApps/platform-android__view-larkNeeded.dark.png` |
| platform=android, view=larkNeeded | light | `IOSBotChatApps/platform-android__view-larkNeeded.light.png` |
| platform=android, view=larkReplace | dark | `IOSBotChatApps/platform-android__view-larkReplace.dark.png` |
| platform=android, view=larkReplace | light | `IOSBotChatApps/platform-android__view-larkReplace.light.png` |
| platform=android, view=larkRejected | dark | `IOSBotChatApps/platform-android__view-larkRejected.dark.png` |
| platform=android, view=larkRejected | light | `IOSBotChatApps/platform-android__view-larkRejected.light.png` |
| platform=android, view=larkDisabled | dark | `IOSBotChatApps/platform-android__view-larkDisabled.dark.png` |
| platform=android, view=larkDisabled | light | `IOSBotChatApps/platform-android__view-larkDisabled.light.png` |
| platform=android, view=larkMention | dark | `IOSBotChatApps/platform-android__view-larkMention.dark.png` |
| platform=android, view=larkMention | light | `IOSBotChatApps/platform-android__view-larkMention.light.png` |
| platform=android, view=larkOffline | dark | `IOSBotChatApps/platform-android__view-larkOffline.dark.png` |
| platform=android, view=larkOffline | light | `IOSBotChatApps/platform-android__view-larkOffline.light.png` |
| platform=android, view=larkAccess | dark | `IOSBotChatApps/platform-android__view-larkAccess.dark.png` |
| platform=android, view=larkAccess | light | `IOSBotChatApps/platform-android__view-larkAccess.light.png` |
| platform=android, view=larkRemove | dark | `IOSBotChatApps/platform-android__view-larkRemove.dark.png` |
| platform=android, view=larkRemove | light | `IOSBotChatApps/platform-android__view-larkRemove.light.png` |
| platform=android, view=larkRemoved | dark | `IOSBotChatApps/platform-android__view-larkRemoved.dark.png` |
| platform=android, view=larkRemoved | light | `IOSBotChatApps/platform-android__view-larkRemoved.light.png` |

## Shared components

- **DeskBotChatApps** (theme={{theme}}, platform={{platform}}, view={{view}})

## Token

`--danger`, `--fg-muted`, `--fill-regular`, `--fill-strong`, `--line-hair`, `--radius-capsule`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskBotChatApps**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
