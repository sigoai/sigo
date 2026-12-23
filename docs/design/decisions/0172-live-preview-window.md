---
id: 0172
title: "Live preview opens at once in its own window: the page is a card in Sigo's frame, it renews itself, and Sigo's native side owns it"
group: Bots (decided 2026-12-22)
date: 2026-12-22
---

# 0172 Live preview opens at once in its own window

> 2026-12-22, for SIGO-1215. The owner asked for the best experience without regard to history, and for this board to be handed to implementation.
>
> 2026-12-23, decided by the maintainer: the board of [0178](./0178-one-dialog-and-plain-words.md) is approved with two corrections. `expired` stays, and `serverStopped` offers `Open terminal`, not `Start it again`. The button of `unavailable` names the Bot (`Open Sentry on-call`).

## Background

[0050](./0050-bot-chat-and-cards.md) says the desktop opens a live preview in a separate window, but no board drew it. The native app sends the one-time link to the default browser instead. The preview session then lives in the browser's profile, and an ended session or a stopped server shows raw JSON.

## Decision

### Window

- **One native window for each preview** (a computer and a delivery proof). `Open preview` on one that is open brings it forward and keeps its page. Another revision is another window, so two can be compared.
- **It opens on the click**, before the computer answers. `Wake and preview` does the same and shows the waking in the window. The card in the Bot conversation does not wait.
- 1120 by 760 at first, at least 480 by 360, inside the work area of the display. The last size is kept. Minimize, zoom and full screen work. Windows are not restored after a restart of Sigo.
- **The page is a card in Sigo's frame**: `surface-ground` around it, 8px at the sides and bottom, `radius-card`, a 44px title row above. This is the card of [0168](./0168-main-window-one-tree-one-sheet.md). The page can't draw over the frame, so what the frame says can be trusted. The page keeps its own colors.
- **Title row**: window controls, Back, Forward, the preview's title, its computer in `fg-subtle`, and Reload at the right. The empty part moves the window. There is no address and no Open in browser: the link works once and belongs to this window.
- Keys: `⌘R` Reload, `⌘[` and `⌘]` Back and Forward, `⌘W` close. A link to another site opens in the default browser, only when a person clicks it.

### States

Board: [`DeskLivePreview`](../DeskLivePreview.dc.html).

| State           | When                                                       | How it ends                                       |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------- |
| `opening`       | From the click; the words appear after 300 ms              | The first page is drawn                           |
| `slow`          | 8 s without a page                                         | The same, or `Try again`                          |
| `waking`        | The preview is asleep; the time is the computer's estimate | The same                                          |
| `ready`         | The page is shown                                          | —                                                 |
| `reconnecting`  | The connection dropped; the page stays                     | By itself                                         |
| `offline`       | 10 s without a connection; the page stays                  | By itself                                         |
| `offlineAtOpen` | The computer is offline and there is no page yet           | By itself, or `Try again`                         |
| `serverStopped` | The computer answers, the preview server does not          | By itself; `Open terminal` goes to its terminal   |
| `expired`       | Sigo asked for a new session and was refused               | `Reopen preview` opens the page the person was on |
| `unavailable`   | The proof is gone or can't be previewed                    | `Go to Bot` brings the main window to that Bot    |

- **A preview does not run out while its window is open.** Sigo renews the session before it ends, without a reload. After sleep it opens a new session at the same page. `expired` is only for a refusal.
- **Status never moves the page.** It is in the title row; the offline notice floats at the bottom of the card.
- Sigo draws every failure. The JSON of the computer or the relay is never shown.
- `Open terminal` is hidden when the proof has no terminal; `Try again` is then the primary button.

### Ownership

- **The native side owns the preview**: it asks the computer for the grant, checks the link, opens it and renews it. The Web surface only says which preview to open (computer, Bot, proof, title, whether to wake), and never holds the link on the desktop.
- Each window has its own data store in memory. Closing the window ends the session and clears the data.

## Rationale

- A window on the click answers at once; a wait on the card would be a second place to look.
- A person reviewing a page should not meet a 15-minute limit that exists for safety. Renewing from the trusted side keeps the limit for a leaked session and removes it for the person.
- A frame that the page can't touch is what tells Sigo's words from the page's words.

## Rejected alternatives

- **A Web surface tab in the main window**: it hides the Bot conversation, which people compare with the page.
- **The default browser with a stricter check**: the session still leaves Sigo, and Sigo can't renew it or explain a failure.
- **An address field**: a proxied path means nothing to a person, and copying it gives a link that does not work.

## Not covered

Port discovery, live reload, requests other than GET and HEAD, and feedback on a selection (SIGO-342). Web and Mobile keep how they open a preview.

## Superseded old decisions

None. This details the desktop part of [0050](./0050-bot-chat-and-cards.md).

## Corresponding check rules

- `pnpm design:render DeskLivePreview` shows the same frame in every state, and the same page with and without a notice.
- A `@desktop-native` test opens a preview, checks the window, and checks that no snapshot or log holds `preview/redeem`.
