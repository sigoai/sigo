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

On a second review of the boards the owner found the stream busy: tool lines led with a chevron and a kind icon in 12px under 15px prose, indented and spaced apart; the background strip carried kind marks and an orange running dot, with the task in nearly the name's color; the request header had a radio-like icon; the empty conversation looked bare; and the board drew a reply's list as a special dotted list that real Markdown never produces.

## Decision

- **Composer box.** `radius-panel` (16), padding 8, `surface-float` on the new `elevation-composer` (0.5px ring plus `0 4px 20px` at 3.5% light / 30% dark) instead of `elevation-rest` and a hairline. While its field has focus the box moves to `elevation-composer-focus` (ring 16% / 18%, shadow 7.5% / 45%). Session Chat and Bot chat share it through `composer-look.ts`. An empty Send is `fill-faint` with an `fg-subtle` arrow in both.
- **Request inside the composer.** No rule under the request; spacing alone separates it from the text field. Options are rows with `px-2`; the focused row is marked by `fill-hover` alone (no `›`); keycaps are `fill-faint` with `fg-subtle` digits.
- **Copy answers on the button.** A message's Copy and a code block's Copy swap to a check (`Copied` for the code block's label) for 1.5s once the clipboard write succeeds; no success toast. A failed write keeps the icon and toasts the reason. Message actions are 28px with 12px time. Bot replies get the same hover Copy row; their look matches session Chat, their components stay their own (owner's call).
- **Chat type.** Body stays 15/24 (Claude's value for Chinese, the owner's main language; sans, not Claude's serif, owner's call). Paragraph spacing 12px; code blocks and tables 13/20.
- **Bot decision cards.** The card frame is a 0.5px hairline without `elevation-rest`. Question options are `fill-faint` rows (`radius-row`, 32px) instead of outlined capsules. Secondary buttons are `fill-regular`, `fill-strong` on hover, without outline or shadow. The guardrail rule box is neutral `fill-faint`; the header and attention ring carry the alert.
- **Tool lines.** Tool rows, tool groups, the plan line, the changes line and `Started in background` read as quiet lines of the reply: words first, aligned with its text, 14/20 `fg-subtle`, with no chevron or kind icon before them. A running call ends with a small spinner, a failed call names itself in `danger`, and the chevron follows the words. An open line has no fill; its text darkens to `fg-muted`, as on hover. Bodies open under the words without an indent. `Worked for` uses the same 14/20, and the stream's entries sit 16 apart instead of 20. This moves status off the kind icon (decision 0098).
- **Background strip.** No kind marks and no `status-active` dot: the name in `fg` 500, its task in the lighter `fg-subtle`, a small `fg-subtle` spinner while it runs; the folded summary ends with the same spinner.
- **Request header and fallback.** No icon before `Waiting for reply · 4 min`, which is `fg-subtle`. The question takes the reply's 15px; Desk options sit 2px apart. Answering in the terminal remains only for a question Chat cannot pick for (a Codex question with several questions or more than nine options): `This one can only be answered in the terminal` and `Open in terminal` as a secondary button.
- **Empty conversation.** Centred in the pane, 48px above the middle: the agent's mark at 32, `What should we work on?` at 22/28 weight 500, then the agent, the folder by name (its path as the tooltip) and the branch, each folder and branch after an icon, and the `/` and `@` pills on `fill-faint` without a ring.
- **Lists.** Boards draw an agent's list as the Markdown it writes, as Chat renders it.
- **Space folder.** On Desktop, a Space row's context menu offers `Open in Finder` (macOS), `Open in File Explorer` (Windows) or `Open in File Manager` (Linux) for a Space on this computer with a folder; it opens the folder itself. Hidden on Web, for remote Computers and for remote machine Spaces.

## Consequences

- New tokens `elevation-composer` and `elevation-composer-focus` (web only; mobile marked absent until its pass).
- Boards ChatThread, ChatComposer, RequestCard, DeskBotChat, BotDecisionCard, ChatToolRow and ChatToolGroup, and the specs `chat-thread.spec.md`, `message-composer.spec.md`, `request-card.spec.md`, `chat-tool-group.spec.md`, `chat-background-strip.spec.md` and `ChatToolRow.spec.md`, follow these values; Gallery baselines change for chat, composer, tool, request card and decision card entries.
- The `checklist` entry kind has no producer; web keeps its renderer until mobile, which also draws it, gets its pass.
- Not decided here: Bot reply code blocks (Bot markdown has no code Copy yet), the Claude-style 1.4 Latin line height (no reliable per-message language signal), mobile.
