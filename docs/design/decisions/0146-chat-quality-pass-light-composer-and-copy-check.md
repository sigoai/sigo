---
id: 0146
title: "Chat quality pass: a soft composer without an outline, Copy that turns into a check, lighter request and decision cards, Space folder in the OS file manager"
group: Chat (decided 2026-12-15)
date: 2026-12-15
---

# 0146 Chat quality pass: a soft composer without an outline, Copy that turns into a check, lighter request and decision cards, Space folder in the OS file manager

> 2026-12-15. Revises [Decision 0119](./0119-chat-composer-row-menus-live-row-and-edit-diffs.md) (composer box) and [Decision 0134](./0134-light-palette-grouped-surfaces-and-airy-chat.md) (chat spec values), and the RequestCard option marker of [Decision 0117](./0117-chat-task-board-and-status-line.md). Web and Desktop only; iOS and Android follow in their own pass.

## Background

The owner asked for Chat to feel light and effortless, benchmarked on the Claude app. The composer felt stiff: a hard 1px outline at 8% plus a 0.5px ring, no blur, and no change on focus. Copy raised a toast instead of answering on the button. Request options carried a terminal-style `›` and grey keycaps; Bot decision cards stacked outlined capsules, double outlines and a tinted rule box.

Reference values were read from the Claude app's own stylesheet: prose 15px with a 1.4 line height for Latin and 1.6 for Chinese, Japanese and Korean; paragraph spacing 0.75em; code 13/19; captions 13/17; a 14px composer radius with no outline, a hairline ring and a wide faint shadow (`0 4px 20px`, black 3.5%) that deepens on focus (7.5%) with a darker ring; Copy swaps its icon for a check.

## Decision

- **Composer box.** `radius-panel` (16), padding 8, `surface-float` on the new `elevation-composer` (0.5px ring plus `0 4px 20px` at 3.5% light / 30% dark) instead of `elevation-rest` and a hairline. While its field has focus the box moves to `elevation-composer-focus` (ring 16% / 18%, shadow 7.5% / 45%). Session Chat and Bot chat share it through `composer-look.ts`. An empty Send is `fill-faint` with an `fg-subtle` arrow in both.
- **Request inside the composer.** No rule under the request; spacing alone separates it from the text field. Options are rows with `px-2`; the focused row is marked by `fill-hover` alone (no `›`); keycaps are `fill-faint` with `fg-subtle` digits.
- **Copy answers on the button.** A message's Copy and a code block's Copy swap to a check (`Copied` for the code block's label) for 1.5s once the clipboard write succeeds; no success toast. A failed write keeps the icon and toasts the reason. Message actions are 28px with 12px time. Bot replies get the same hover Copy row; their look matches session Chat, their components stay their own (owner's call).
- **Chat type.** Body stays 15/24 (Claude's value for Chinese, the owner's main language; sans, not Claude's serif, owner's call). Paragraph spacing 12px; code blocks and tables 13/20.
- **Bot decision cards.** The card frame is a 0.5px hairline without `elevation-rest`. Question options are `fill-faint` rows (`radius-row`, 32px) instead of outlined capsules. Secondary buttons are `fill-regular`, `fill-strong` on hover, without outline or shadow. The guardrail rule box is neutral `fill-faint`; the header and attention ring carry the alert.
- **Space folder.** On Desktop, a Space row's context menu offers `Open in Finder` (macOS), `Open in File Explorer` (Windows) or `Open in File Manager` (Linux) for a Space on this computer with a folder; it opens the folder itself. Hidden on Web, for remote Computers and for remote machine Spaces.

## Consequences

- New tokens `elevation-composer` and `elevation-composer-focus` (web only; mobile marked absent until its pass).
- Boards ChatThread, ChatComposer, RequestCard, DeskBotChat and BotDecisionCard, and the specs `chat-thread.spec.md`, `message-composer.spec.md` and `request-card.spec.md`, follow these values; Gallery baselines change for chat, composer, request card and decision card entries.
- Not decided here: Bot reply code blocks (Bot markdown has no code Copy yet), the Claude-style 1.4 Latin line height (no reliable per-message language signal), mobile.
