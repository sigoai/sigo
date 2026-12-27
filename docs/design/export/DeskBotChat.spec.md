<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot session (DeskBotChat)

- Source: [DeskBotChat.dc.html](../DeskBotChat.dc.html)
- Source hash: `sha256:d4e7741156ec15ca`
- Page title: Desktop · Bot session
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | guardrail / review / reviewOffline / superseded / leftover / waits / question / failure / reconnect / connect / turnOn / working / modelError / interrupted / offline / outOfTime / noModel / notInstalled / signIn / limitReached / keyRejected / loading / loadingLong / notLoaded / updateNeeded / deleted / viaTelegram / proposal | "guardrail" |
| `panel` | enum | closed / tasks / materials / settings / materialsEmpty / outside / oneOutside / oneOutsideWorking / oneOutsideEnded | "closed" |
| `width` | enum | wide / narrow | "wide" |
| `home` | data | — | — |
| `fresh` | enum | none / confirm / starting / answering / deciding / offline / outdated / unconfirmed / done | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, panel=closed / tasks / materials, state=guardrail, width=wide | desktop | partial | 0 |
| platform=desktop, panel=tasks, state=guardrail, width=narrow | desktop | partial | 0 |
| platform=desktop, panel=closed, state=offline / outOfTime, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=noModel / notInstalled / signIn / limitReached / keyRejected | desktop | partial | 0 |
| platform=desktop, panel=settings, state=guardrail / keyRejected | desktop | partial | 0 |
| platform=desktop, panel=closed, state=notLoaded / updateNeeded / deleted | desktop | partial | 0 |
| platform=desktop, panel=closed, state=question / working / modelError / interrupted / loading / loadingLong, width=wide | desktop | not-started | 0 |
| platform=web, panel=closed / tasks / materials, state=guardrail, width=wide | web | implemented | 0 |
| platform=web, panel=tasks, state=guardrail, width=narrow | web | implemented | 0 |
| platform=web, panel=closed, state=offline / outOfTime | web | implemented | 0 |
| platform=web, panel=closed, state=noModel / notInstalled / signIn / limitReached / keyRejected | web | implemented | 0 |
| platform=web, panel=settings, state=guardrail / keyRejected | web | partial | 0 |
| platform=web, panel=closed, state=notLoaded / updateNeeded / deleted | web | implemented | 0 |
| platform=desktop, fresh=confirm / deciding / outdated | desktop | implemented | 1 |
| platform=desktop, fresh=starting / answering / offline / unconfirmed / done | desktop | partial | 0 |
| platform=desktop, panel=closed, state=reconnect / connect / turnOn | desktop | not-started | 0 |
| platform=web, panel=closed, state=reconnect / connect / turnOn | web | not-started | 0 |
| platform=desktop, panel=closed, state=review / reviewOffline / superseded / leftover / failure, width=wide | desktop | not-started | 0 |
| platform=desktop, panel=closed, state=waits, width=wide | desktop | partial | 0 |
| platform=web, panel=closed, state=waits, width=wide | web | partial | 0 |
| platform=web, panel=closed, state=review / reviewOffline / superseded / leftover / failure, width=wide | web | not-started | 0 |
| platform=desktop, panel=materials / materialsEmpty / outside / oneOutside / oneOutsideWorking / oneOutsideEnded, state=guardrail, width=wide, fresh=none | desktop | not-started | 0 |
| platform=desktop, panel=outside / oneOutside, state=offline, width=wide, fresh=none | desktop | not-started | 0 |
| platform=desktop, panel=oneOutside, state=guardrail, width=narrow, fresh=none | desktop | not-started | 0 |
| platform=desktop, panel=oneOutside, state=guardrail, width=wide, fresh=confirm / unconfirmed | desktop | not-started | 0 |
| platform=desktop, panel=closed, state=proposal, width=wide, fresh=none | desktop | not-started | 0 |
| platform=desktop, panel=closed, state=viaTelegram, width=wide, fresh=none | desktop | partial | 0 |
| platform=web, panel=materials / materialsEmpty / outside / oneOutside / oneOutsideWorking / oneOutsideEnded, state=guardrail, width=wide, fresh=none | web | not-started | 0 |
| platform=web, panel=outside / oneOutside, state=offline, width=wide, fresh=none | web | not-started | 0 |
| platform=web, panel=oneOutside, state=guardrail, width=narrow, fresh=none | web | not-started | 0 |
| platform=web, panel=oneOutside, state=guardrail, width=wide, fresh=confirm / unconfirmed | web | not-started | 0 |
| platform=web, panel=closed, state=proposal, width=wide, fresh=none | web | not-started | 0 |
| platform=web, panel=closed, state=viaTelegram, width=wide, fresh=none | web | partial | 0 |

State screenshots (run `pnpm design:render DeskBotChat` into `docs/design/export/DeskBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=guardrail, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-closed__width-wide.dark.png` |
| platform=desktop, state=guardrail, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-guardrail__panel-closed__width-wide.light.png` |
| platform=desktop, state=guardrail, panel=tasks, width=wide | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-tasks__width-wide.dark.png` |
| platform=desktop, state=guardrail, panel=tasks, width=wide | light | `DeskBotChat/platform-desktop__state-guardrail__panel-tasks__width-wide.light.png` |
| platform=desktop, state=guardrail, panel=materials, width=wide | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-materials__width-wide.dark.png` |
| platform=desktop, state=guardrail, panel=materials, width=wide | light | `DeskBotChat/platform-desktop__state-guardrail__panel-materials__width-wide.light.png` |
| platform=desktop, state=guardrail, panel=tasks, width=narrow | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-tasks__width-narrow.dark.png` |
| platform=desktop, state=guardrail, panel=tasks, width=narrow | light | `DeskBotChat/platform-desktop__state-guardrail__panel-tasks__width-narrow.light.png` |
| platform=desktop, state=offline, panel=closed, fresh=none | dark | `DeskBotChat/platform-desktop__state-offline__panel-closed__fresh-none.dark.png` |
| platform=desktop, state=offline, panel=closed, fresh=none | light | `DeskBotChat/platform-desktop__state-offline__panel-closed__fresh-none.light.png` |
| platform=desktop, state=outOfTime, panel=closed, fresh=none | dark | `DeskBotChat/platform-desktop__state-outOfTime__panel-closed__fresh-none.dark.png` |
| platform=desktop, state=outOfTime, panel=closed, fresh=none | light | `DeskBotChat/platform-desktop__state-outOfTime__panel-closed__fresh-none.light.png` |
| platform=desktop, state=noModel, panel=closed | dark | `DeskBotChat/platform-desktop__state-noModel__panel-closed.dark.png` |
| platform=desktop, state=noModel, panel=closed | light | `DeskBotChat/platform-desktop__state-noModel__panel-closed.light.png` |
| platform=desktop, state=notInstalled, panel=closed | dark | `DeskBotChat/platform-desktop__state-notInstalled__panel-closed.dark.png` |
| platform=desktop, state=notInstalled, panel=closed | light | `DeskBotChat/platform-desktop__state-notInstalled__panel-closed.light.png` |
| platform=desktop, state=signIn, panel=closed | dark | `DeskBotChat/platform-desktop__state-signIn__panel-closed.dark.png` |
| platform=desktop, state=signIn, panel=closed | light | `DeskBotChat/platform-desktop__state-signIn__panel-closed.light.png` |
| platform=desktop, state=limitReached, panel=closed | dark | `DeskBotChat/platform-desktop__state-limitReached__panel-closed.dark.png` |
| platform=desktop, state=limitReached, panel=closed | light | `DeskBotChat/platform-desktop__state-limitReached__panel-closed.light.png` |
| platform=desktop, state=keyRejected, panel=closed | dark | `DeskBotChat/platform-desktop__state-keyRejected__panel-closed.dark.png` |
| platform=desktop, state=keyRejected, panel=closed | light | `DeskBotChat/platform-desktop__state-keyRejected__panel-closed.light.png` |
| platform=desktop, state=guardrail, panel=settings | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-settings.dark.png` |
| platform=desktop, state=guardrail, panel=settings | light | `DeskBotChat/platform-desktop__state-guardrail__panel-settings.light.png` |
| platform=desktop, state=keyRejected, panel=settings | dark | `DeskBotChat/platform-desktop__state-keyRejected__panel-settings.dark.png` |
| platform=desktop, state=keyRejected, panel=settings | light | `DeskBotChat/platform-desktop__state-keyRejected__panel-settings.light.png` |
| platform=desktop, state=notLoaded, panel=closed | dark | `DeskBotChat/platform-desktop__state-notLoaded__panel-closed.dark.png` |
| platform=desktop, state=notLoaded, panel=closed | light | `DeskBotChat/platform-desktop__state-notLoaded__panel-closed.light.png` |
| platform=desktop, state=updateNeeded, panel=closed | dark | `DeskBotChat/platform-desktop__state-updateNeeded__panel-closed.dark.png` |
| platform=desktop, state=updateNeeded, panel=closed | light | `DeskBotChat/platform-desktop__state-updateNeeded__panel-closed.light.png` |
| platform=desktop, state=deleted, panel=closed | dark | `DeskBotChat/platform-desktop__state-deleted__panel-closed.dark.png` |
| platform=desktop, state=deleted, panel=closed | light | `DeskBotChat/platform-desktop__state-deleted__panel-closed.light.png` |
| platform=desktop, state=question, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-question__panel-closed__width-wide.dark.png` |
| platform=desktop, state=question, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-question__panel-closed__width-wide.light.png` |
| platform=desktop, state=working, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-working__panel-closed__width-wide.dark.png` |
| platform=desktop, state=working, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-working__panel-closed__width-wide.light.png` |
| platform=desktop, state=modelError, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-modelError__panel-closed__width-wide.dark.png` |
| platform=desktop, state=modelError, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-modelError__panel-closed__width-wide.light.png` |
| platform=desktop, state=interrupted, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-interrupted__panel-closed__width-wide.dark.png` |
| platform=desktop, state=interrupted, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-interrupted__panel-closed__width-wide.light.png` |
| platform=desktop, state=loading, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-loading__panel-closed__width-wide.dark.png` |
| platform=desktop, state=loading, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-loading__panel-closed__width-wide.light.png` |
| platform=desktop, state=loadingLong, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-loadingLong__panel-closed__width-wide.dark.png` |
| platform=desktop, state=loadingLong, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-loadingLong__panel-closed__width-wide.light.png` |
| platform=web, state=guardrail, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-guardrail__panel-closed__width-wide.dark.png` |
| platform=web, state=guardrail, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-guardrail__panel-closed__width-wide.light.png` |
| platform=web, state=guardrail, panel=tasks, width=wide | dark | `DeskBotChat/platform-web__state-guardrail__panel-tasks__width-wide.dark.png` |
| platform=web, state=guardrail, panel=tasks, width=wide | light | `DeskBotChat/platform-web__state-guardrail__panel-tasks__width-wide.light.png` |
| platform=web, state=guardrail, panel=materials, width=wide | dark | `DeskBotChat/platform-web__state-guardrail__panel-materials__width-wide.dark.png` |
| platform=web, state=guardrail, panel=materials, width=wide | light | `DeskBotChat/platform-web__state-guardrail__panel-materials__width-wide.light.png` |
| platform=web, state=guardrail, panel=tasks, width=narrow | dark | `DeskBotChat/platform-web__state-guardrail__panel-tasks__width-narrow.dark.png` |
| platform=web, state=guardrail, panel=tasks, width=narrow | light | `DeskBotChat/platform-web__state-guardrail__panel-tasks__width-narrow.light.png` |
| platform=web, state=offline, panel=closed | dark | `DeskBotChat/platform-web__state-offline__panel-closed.dark.png` |
| platform=web, state=offline, panel=closed | light | `DeskBotChat/platform-web__state-offline__panel-closed.light.png` |
| platform=web, state=outOfTime, panel=closed | dark | `DeskBotChat/platform-web__state-outOfTime__panel-closed.dark.png` |
| platform=web, state=outOfTime, panel=closed | light | `DeskBotChat/platform-web__state-outOfTime__panel-closed.light.png` |
| platform=web, state=noModel, panel=closed | dark | `DeskBotChat/platform-web__state-noModel__panel-closed.dark.png` |
| platform=web, state=noModel, panel=closed | light | `DeskBotChat/platform-web__state-noModel__panel-closed.light.png` |
| platform=web, state=notInstalled, panel=closed | dark | `DeskBotChat/platform-web__state-notInstalled__panel-closed.dark.png` |
| platform=web, state=notInstalled, panel=closed | light | `DeskBotChat/platform-web__state-notInstalled__panel-closed.light.png` |
| platform=web, state=signIn, panel=closed | dark | `DeskBotChat/platform-web__state-signIn__panel-closed.dark.png` |
| platform=web, state=signIn, panel=closed | light | `DeskBotChat/platform-web__state-signIn__panel-closed.light.png` |
| platform=web, state=limitReached, panel=closed | dark | `DeskBotChat/platform-web__state-limitReached__panel-closed.dark.png` |
| platform=web, state=limitReached, panel=closed | light | `DeskBotChat/platform-web__state-limitReached__panel-closed.light.png` |
| platform=web, state=keyRejected, panel=closed | dark | `DeskBotChat/platform-web__state-keyRejected__panel-closed.dark.png` |
| platform=web, state=keyRejected, panel=closed | light | `DeskBotChat/platform-web__state-keyRejected__panel-closed.light.png` |
| platform=web, state=guardrail, panel=settings | dark | `DeskBotChat/platform-web__state-guardrail__panel-settings.dark.png` |
| platform=web, state=guardrail, panel=settings | light | `DeskBotChat/platform-web__state-guardrail__panel-settings.light.png` |
| platform=web, state=keyRejected, panel=settings | dark | `DeskBotChat/platform-web__state-keyRejected__panel-settings.dark.png` |
| platform=web, state=keyRejected, panel=settings | light | `DeskBotChat/platform-web__state-keyRejected__panel-settings.light.png` |
| platform=web, state=notLoaded, panel=closed | dark | `DeskBotChat/platform-web__state-notLoaded__panel-closed.dark.png` |
| platform=web, state=notLoaded, panel=closed | light | `DeskBotChat/platform-web__state-notLoaded__panel-closed.light.png` |
| platform=web, state=updateNeeded, panel=closed | dark | `DeskBotChat/platform-web__state-updateNeeded__panel-closed.dark.png` |
| platform=web, state=updateNeeded, panel=closed | light | `DeskBotChat/platform-web__state-updateNeeded__panel-closed.light.png` |
| platform=web, state=deleted, panel=closed | dark | `DeskBotChat/platform-web__state-deleted__panel-closed.dark.png` |
| platform=web, state=deleted, panel=closed | light | `DeskBotChat/platform-web__state-deleted__panel-closed.light.png` |
| platform=desktop, fresh=confirm | dark | `DeskBotChat/platform-desktop__fresh-confirm.dark.png` |
| platform=desktop, fresh=confirm | light | `DeskBotChat/platform-desktop__fresh-confirm.light.png` |
| platform=desktop, fresh=deciding | dark | `DeskBotChat/platform-desktop__fresh-deciding.dark.png` |
| platform=desktop, fresh=deciding | light | `DeskBotChat/platform-desktop__fresh-deciding.light.png` |
| platform=desktop, fresh=outdated | dark | `DeskBotChat/platform-desktop__fresh-outdated.dark.png` |
| platform=desktop, fresh=outdated | light | `DeskBotChat/platform-desktop__fresh-outdated.light.png` |
| platform=desktop, fresh=starting | dark | `DeskBotChat/platform-desktop__fresh-starting.dark.png` |
| platform=desktop, fresh=starting | light | `DeskBotChat/platform-desktop__fresh-starting.light.png` |
| platform=desktop, fresh=answering | dark | `DeskBotChat/platform-desktop__fresh-answering.dark.png` |
| platform=desktop, fresh=answering | light | `DeskBotChat/platform-desktop__fresh-answering.light.png` |
| platform=desktop, fresh=offline | dark | `DeskBotChat/platform-desktop__fresh-offline.dark.png` |
| platform=desktop, fresh=offline | light | `DeskBotChat/platform-desktop__fresh-offline.light.png` |
| platform=desktop, fresh=unconfirmed | dark | `DeskBotChat/platform-desktop__fresh-unconfirmed.dark.png` |
| platform=desktop, fresh=unconfirmed | light | `DeskBotChat/platform-desktop__fresh-unconfirmed.light.png` |
| platform=desktop, fresh=done | dark | `DeskBotChat/platform-desktop__fresh-done.dark.png` |
| platform=desktop, fresh=done | light | `DeskBotChat/platform-desktop__fresh-done.light.png` |
| platform=desktop, state=reconnect, panel=closed | dark | `DeskBotChat/platform-desktop__state-reconnect__panel-closed.dark.png` |
| platform=desktop, state=reconnect, panel=closed | light | `DeskBotChat/platform-desktop__state-reconnect__panel-closed.light.png` |
| platform=desktop, state=connect, panel=closed | dark | `DeskBotChat/platform-desktop__state-connect__panel-closed.dark.png` |
| platform=desktop, state=connect, panel=closed | light | `DeskBotChat/platform-desktop__state-connect__panel-closed.light.png` |
| platform=desktop, state=turnOn, panel=closed | dark | `DeskBotChat/platform-desktop__state-turnOn__panel-closed.dark.png` |
| platform=desktop, state=turnOn, panel=closed | light | `DeskBotChat/platform-desktop__state-turnOn__panel-closed.light.png` |
| platform=web, state=reconnect, panel=closed | dark | `DeskBotChat/platform-web__state-reconnect__panel-closed.dark.png` |
| platform=web, state=reconnect, panel=closed | light | `DeskBotChat/platform-web__state-reconnect__panel-closed.light.png` |
| platform=web, state=connect, panel=closed | dark | `DeskBotChat/platform-web__state-connect__panel-closed.dark.png` |
| platform=web, state=connect, panel=closed | light | `DeskBotChat/platform-web__state-connect__panel-closed.light.png` |
| platform=web, state=turnOn, panel=closed | dark | `DeskBotChat/platform-web__state-turnOn__panel-closed.dark.png` |
| platform=web, state=turnOn, panel=closed | light | `DeskBotChat/platform-web__state-turnOn__panel-closed.light.png` |
| platform=desktop, state=review, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-review__panel-closed__width-wide.dark.png` |
| platform=desktop, state=review, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-review__panel-closed__width-wide.light.png` |
| platform=desktop, state=reviewOffline, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-reviewOffline__panel-closed__width-wide.dark.png` |
| platform=desktop, state=reviewOffline, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-reviewOffline__panel-closed__width-wide.light.png` |
| platform=desktop, state=superseded, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-superseded__panel-closed__width-wide.dark.png` |
| platform=desktop, state=superseded, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-superseded__panel-closed__width-wide.light.png` |
| platform=desktop, state=leftover, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-leftover__panel-closed__width-wide.dark.png` |
| platform=desktop, state=leftover, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-leftover__panel-closed__width-wide.light.png` |
| platform=desktop, state=failure, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-failure__panel-closed__width-wide.dark.png` |
| platform=desktop, state=failure, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-failure__panel-closed__width-wide.light.png` |
| platform=desktop, state=waits, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-waits__panel-closed__width-wide.dark.png` |
| platform=desktop, state=waits, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-waits__panel-closed__width-wide.light.png` |
| platform=web, state=waits, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-waits__panel-closed__width-wide.dark.png` |
| platform=web, state=waits, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-waits__panel-closed__width-wide.light.png` |
| platform=web, state=review, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-review__panel-closed__width-wide.dark.png` |
| platform=web, state=review, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-review__panel-closed__width-wide.light.png` |
| platform=web, state=reviewOffline, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-reviewOffline__panel-closed__width-wide.dark.png` |
| platform=web, state=reviewOffline, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-reviewOffline__panel-closed__width-wide.light.png` |
| platform=web, state=superseded, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-superseded__panel-closed__width-wide.dark.png` |
| platform=web, state=superseded, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-superseded__panel-closed__width-wide.light.png` |
| platform=web, state=leftover, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-leftover__panel-closed__width-wide.dark.png` |
| platform=web, state=leftover, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-leftover__panel-closed__width-wide.light.png` |
| platform=web, state=failure, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-failure__panel-closed__width-wide.dark.png` |
| platform=web, state=failure, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-failure__panel-closed__width-wide.light.png` |
| platform=desktop, state=guardrail, panel=materials, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-materials__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=materials, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-materials__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=materialsEmpty, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-materialsEmpty__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=materialsEmpty, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-materialsEmpty__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=outside, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-outside__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=outside, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-outside__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutsideWorking, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsideWorking__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutsideWorking, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsideWorking__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutsideEnded, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsideEnded__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutsideEnded, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsideEnded__width-wide__fresh-none.light.png` |
| platform=desktop, state=offline, panel=outside, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-offline__panel-outside__width-wide__fresh-none.dark.png` |
| platform=desktop, state=offline, panel=outside, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-offline__panel-outside__width-wide__fresh-none.light.png` |
| platform=desktop, state=offline, panel=oneOutside, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-offline__panel-oneOutside__width-wide__fresh-none.dark.png` |
| platform=desktop, state=offline, panel=oneOutside, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-offline__panel-oneOutside__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-narrow__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=confirm | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-confirm.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=confirm | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-confirm.light.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=unconfirmed | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-unconfirmed.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=unconfirmed | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-unconfirmed.light.png` |
| platform=desktop, state=proposal, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-proposal__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=proposal, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-proposal__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=viaTelegram, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-viaTelegram__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=viaTelegram, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-viaTelegram__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=materials, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-materials__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=materials, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-materials__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=materialsEmpty, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-materialsEmpty__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=materialsEmpty, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-materialsEmpty__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=outside, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-outside__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=outside, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-outside__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutsideWorking, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutsideWorking__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=oneOutsideWorking, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutsideWorking__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutsideEnded, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutsideEnded__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=oneOutsideEnded, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutsideEnded__width-wide__fresh-none.light.png` |
| platform=web, state=offline, panel=outside, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-offline__panel-outside__width-wide__fresh-none.dark.png` |
| platform=web, state=offline, panel=outside, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-offline__panel-outside__width-wide__fresh-none.light.png` |
| platform=web, state=offline, panel=oneOutside, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-offline__panel-oneOutside__width-wide__fresh-none.dark.png` |
| platform=web, state=offline, panel=oneOutside, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-offline__panel-oneOutside__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutside, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-narrow__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=oneOutside, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-narrow__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=confirm | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-confirm.dark.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=confirm | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-confirm.light.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=unconfirmed | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-unconfirmed.dark.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=unconfirmed | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-unconfirmed.light.png` |
| platform=web, state=proposal, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-proposal__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=proposal, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-proposal__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=viaTelegram, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-viaTelegram__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=viaTelegram, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-viaTelegram__panel-closed__width-wide__fresh-none.light.png` |

## Shared components

- **DeskShell** (width={{width}}, theme={{theme}}, platform={{platform}}, bots={{shellBots}}, bot-selected={{bot.name}}, offline-machine={{offlineMachine}}, inbox={{inbox}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{bot.who}}, size=18, quiet={{bot.quiet}})
- **ChatToolRow** (theme={{theme}}, kind=group, bare={{ true }}, words={{talk.work}})
- **ReviewCard** (theme={{theme}}, platform=desk, state=resolved, when=20m)
- **ReviewCard** (theme={{theme}}, platform=desk, state={{v.state}}, checks={{v.checks}}, focused={{v.focused}}, when={{v.when}}, revision={{v.revision}})
- **ReviewCard** (theme={{theme}}, platform=desk, state={{v.state}}, checks={{v.checks}}, focused={{v.focused}}, when={{v.when}}, revision={{v.revision}})
- **BotDecisionCard** (theme={{theme}}, platform=desk, kind={{talk.card.kind}}, cause={{talk.card.cause}}, state={{talk.card.state}}, focused={{talk.card.focused}})
- **ModelNeededCard** (theme={{theme}}, kind={{model}})
- **ChatComposer** (theme={{theme}}, bare={{ true }}, who={{bot.name}}, state={{field.state}}, text={{field.text}}, off={{field.off}})
- **DeskBotMaterials** (theme={{theme}}, view={{home}}, bare={{ true }})

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“{{bot.name}}”
  - header
    - component **MarkIcon**
    - h1 “{{bot.name}}”
    - “{{bot.place}}”
    - button aria-label=“{{panelLabel}}” aria-pressed=“{{panelOpen}}” type=“button” title=“{{panelLabel}} ⌥⌘B”
      - svg
  - if `{{talk}}`
    - “{{talk.when}}”
    - “{{talk.ask}}”
    - p “{{talk.first}}”
    - component **ChatToolRow**
    - if `{{talk.settled}}`
      - component **ReviewCard**
    - if `{{talk.waits}}`
      - ul aria-label=“Waiting to go on”
        - each `{{talk.waits}}` as `w`
          - li
            - “{{w.title}}”
            - “{{w.text}}”
            - if `{{w.button}}`
              - button type=“button” “{{w.button}}”
    - each `{{talk.reviews}}` as `v`
      - component **ReviewCard**
    - if `{{talk.again}}` “{{talk.again}}”
    - if `{{talk.via}}`
      - p “{{talk.via}}”
    - if `{{talk.then}}`
      - p “{{talk.then}}”
    - each `{{talk.after}}` as `v`
      - component **ReviewCard**
    - if `{{talk.card}}`
      - component **BotDecisionCard**
    - if `{{talk.now}}`
      - div role=“status”
        - “{{talk.now}}”
        - “2m”
  - if `{{loading}}`
    - div aria-label=“Loading the conversation”
  - if `{{page}}`
    - div role=“status”
      - p “{{page.title}}”
      - p “{{page.body}}”
      - button type=“button” “{{page.button}}”
  - if `{{dock}}`
    - if `{{model}}`
      - component **ModelNeededCard**
    - if `{{block}}`
      - section role=“status” aria-label=“{{block.title}}”
        - p “{{block.title}}”
        - p “{{block.body}}”
        - each `{{block.buttons}}` as `b`
          - button type=“button” “{{b.text}}”
    - component **ChatComposer**
- if `{{veil}}`
- if `{{home}}`
  - component **DeskBotMaterials**
- if `{{ask}}`
  - section role=“alertdialog” aria-label=“{{ask.title}}” aria-modal=“true”
    - h2 “{{ask.title}}”
    - p “{{ask.body}}”
    - if `{{ask.notice}}`
      - p role=“status” “{{ask.notice}}”
    - button type=“button” “Cancel”
    - button type=“button” “{{ask.action}}”
- if `{{said}}`
  - div role=“status” “{{said}}”

## Copy

### Template

- “{{panelLabel}} ⌥⌘B”
- “Waiting to go on”
- “2m”
- “Loading the conversation”
- “Cancel”

### Script (default data and state-switched copy)

- “Iris”
- “Cloud computer · offline”
- “Sentry on-call”
- “Mac mini · offline”
- “MacBook Pro”
- “Cloud computer”
- “Today, 8:58”
- “People can’t pay in Safari. Can you look?”
- “I found it. Safari holds the click back until the payment window is ready.”
- “Read 12 files, edited 6 files, ran 9 commands”
- “The orders page takes a second to open. Can you find out why?”
- “It reads the whole orders table every time. An index fixes that: on staging it went from 1.2 s to 90 ms.”
- “Show the total on the button too.”
- “Done. I had it checked again, with VoiceOver this time.”
- “Update Vite to 7.2, please.”
- “I started an agent on it in its own Worktree.”
- “What is still open in Linear for Payments v2?”
- “I am looking it up.”
- “Compare the checkout page with our spec: notion.so/payments/checkout-spec”
- “I can’t open that page yet.”
- “Let two coupons work together”
- “Queued · Starts when another agent is finished”
- “Release notes for 0.2.0”
- “Waiting for agent limit · Goes on at 14:30”
- “Update Vite to 7.2”
- “Its terminal cannot be reached · Goes on by itself when it can”
- “Fix Safari pay click”
- “Your text is in the agent’s message field · Send or clear it, and the agent goes on”
- “Open terminal”
- “Tidy the settings page”
- “Sigo cannot read the agent’s message field · Open the terminal to see what it waits for”
- “Now make the checkout page open faster.”
- “I am measuring what makes it slow first.”
- “Measuring the checkout page”
- “via Telegram”
- “I started an agent on it in its own Worktree. I will write to you there and here when it is done.”
- “Write the release notes for 0.2.0 from what was merged.”
- “Today, 8:31”
- “Watch checkout errors and fix what you can.”
- “I look every hour. Error 8F21 is new since this morning, and I am tracing it.”
- “Read 18 files, ran 6 commands”
- “It happens when a coupon is removed twice. I am writing a test for that first.”
- “Mac mini is offline”
- “Sentry on-call goes on when it is back. Two new errors wait for it. You can write now and send it then.”
- “Move to the cloud…”
- “Today’s Cloud computer time is used up”
- “Iris goes on tomorrow at 8:00, or right now on this Mac.”
- “Move to this Mac”
- “See plans”
- “Still waiting for the Cloud computer”
- “It was asleep and is starting. This takes up to a minute.”
- “Try again”
- “Cloud computer is offline”
- “Iris goes on when it is back. You can write now and send it then.”
- “This conversation did not load”
- “The Cloud computer did not reply. Iris may still be working.”
- “Update Sigo to talk to Iris”
- “The Cloud computer already has a newer version. Nothing is lost.”
- “Update Sigo”
- “Iris was deleted”
- “It was deleted on iPhone, together with this conversation. Its pull requests are still on GitHub.”
- “Close”
- “Iris is still answering. Wait until it is done, or stop it.”
- “Iris is waiting for your decision. Approve or decline its request first.”
- “The computer that runs Iris is not connected. Start fresh when it is back.”
- “Update Sigo on the computer that runs Iris first, then try again.”
- “The computer that runs Iris did not confirm it. Check the connection and try again.”
- “Mac mini”
- “Add an index to the orders table”
- “Make the payout export faster”
- “Upgrade Vite to 7.2”
- “Look at the coupon tests too”
- “Add the index in the evening, not now”
- “Hide Bot home”
- “Show Bot home”
- “Start fresh in this conversation?”
- “Start fresh with Iris?”
- “Iris forgets for good what was said here, but you still see the messages, and nothing changes in the chat app.”
- “Iris forgets this conversation for good, but you still see the messages, and its SOUL.md, MEMORY.md, skills and tasks stay as they are.”
- “Starting…”
- “Start fresh”
- “Iris starts fresh with your next message.”
