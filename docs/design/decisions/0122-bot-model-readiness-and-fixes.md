---
id: 0122
title: "Bot model readiness: quiet header status, a fix card in the composer position, readiness on every coding plan in settings, and Error cards for failed or interrupted turns"
group: Bots (decided 2026-12-11)
date: 2026-12-11
---

# 0122 Bot model readiness: quiet header status, a fix card in the composer position, readiness on every coding plan in settings, and Error cards for failed or interrupted turns

> Superseded by [0205](./0205-a-bot-is-one-calm-conversation.md) (2026-12-26): a Bot has an agent, not a model. What is missing stands in the card at the bottom.

> 2026-12-11, SIGO-633 (spec SIGO-631). Visual and copy decisions for [ADR-0057](../../adr/0057-bots-answer-only-with-a-real-model.md); terms follow GLOSSARY **Bot model**, **Coding plan**, and **Model readiness**.

## Background

ADR-0057 removes the stand-in model: a Bot answers only with the Bot model its owner chose, or says why it cannot. The owner needs to see that state, and one action that fixes it, wherever they meet the Bot: the Bot header, the composer, Bot settings, the New Bot dialog, and the conversation when a turn fails. Web, Desktop, and Mobile show the same states with the same copy.

## Decision

### Readiness names and fix actions

| Model readiness                     | Header label       | Fix card title (Iris on Codex)                                            | Fix actions                             |
| ----------------------------------- | ------------------ | ------------------------------------------------------------------------- | --------------------------------------- |
| `Ready`                             | none               | none                                                                      | none                                    |
| `No model`                          | `No model`         | `Iris has no model yet`                                                   | `Open model settings`                   |
| `Not found`                         | `Not found`        | `Codex is not installed on <computer>` plus the install command with Copy | `Choose another model`, `Install guide` |
| `Sign in required`                  | `Sign in required` | `Codex needs you to sign in`                                              | `Choose another model`, `Sign in`       |
| `Limit reached`                     | `Limit reached`    | `Codex limit reached until <reset time>`                                  | `Choose another model`                  |
| API key or custom endpoint rejected | `Key rejected`     | `<Provider> rejected Iris's API key`                                      | `Choose another model`, `Replace key`   |

- `Sign in` opens a terminal on the Bot's computer that runs the agent's own login command (for example `codex login`); readiness turns `Ready` on its own when that terminal exits. On the phone it opens the same terminal in the terminal view.
- `Install guide` opens the vendor's install page; the card also shows the install command, because that is what most owners need.
- `Choose another model` and `Open model settings` open Bot settings at the Bot model section.
- There is no rescan action anywhere. The copy says Sigo notices on its own.
- The rejected-credential case is the credential-invalid state of readiness for an API key or custom endpoint. Its header label is `Key rejected`; it is not a sixth readiness name in GLOSSARY.

### Header

- While `Ready`, the header shows nothing new (quiet by default, [0116](./0116-chat-quiet-by-default.md)).
- Any other readiness adds one dot and the readiness label after the Bot's name and computer note: amber (`status-attention`) for `No model`, `Sign in required`, and `Limit reached`; a hollow subtle ring for `Not found`, matching how an absent agent reads elsewhere; `danger` for `Key rejected`.

### Fix card in the composer position

- While readiness is not `Ready`, a fix card sits directly above the composer, where a failed reply would otherwise appear. It uses the paused-card surface already used for the cloud quota lock (`surface-float`, card radius): sparkle icon, title, one-sentence body, optional command row, right-aligned actions with the fix as the primary button.
- The composer stays so the draft is not lost, but Send is disabled (`fill-faint` / `fg-disabled`). A send refused by the server while the client still thought it was `Ready` shows the same card; no turn and no message are added to the conversation.
- On the phone the card is a full-width grouped card above the input with 44 pt buttons side by side; `Choose another model` shortens to `Other model` when two buttons share the row.
- A Bot whose cloud time is used up keeps the quota lock card instead; readiness only applies once the Bot can run.

### Bot settings, Bot model section

- The section is titled `Bot model` and opens with a three-way segment: `Coding plan`, `API key`, `Custom endpoint`. `Brain model slot`, `BYOK`, `Subscription CLI`, `Hosted`, and `Scan CLIs` are gone.
- `Coding plan` lists Claude Code, Codex, and Antigravity as radio rows. Each row shows its readiness on this Bot's computer as a dot and label (`Ready`, `Not found`, `Sign in required`, `Limit reached · resets <time>`) and, when it has one, its fix as a small button (`Sign in`, `Install guide`). A plan that is not ready can still be selected; the header and fix card then show what is missing.
- With `No model`, a short lead above the list says no coding plan is ready yet and points to signing in or using an API key.
- `API key` shows the saved key row (provider, model ID, masked key, readiness) with `Replace key`.
- A footnote says where readiness was checked and that Routines use the same model. There is no separate routine model picker.

### New Bot

- The New Bot dialog adds one `Bot model` line under `Runs on`: the automatically picked coding plan (Claude Code, then Codex, then Antigravity, first one `Ready` on the chosen computer), `Coding plan · Ready · picked automatically`, and `Change`. The computer card no longer repeats the agent name.
- With nothing ready, the line reads `No model ready` with an amber dot and `Choose…`. Create still works; the new Bot opens with the `No model` header label and fix card, and its created divider omits the model.

### Error decision cards for Bot model failures

- The failed variant of [BotDecisionCard](../BotDecisionCard.dc.html) gets a `cause` axis: `task` (the existing task card, unchanged), `model`, and `interrupted`. The two new causes use the `Error` label from [0050](./0050-bot-chat-and-cards.md) and carry no task ID, because a Bot turn is not a task.
- `model`: title `<Agent> stopped before answering`, a plain cause sentence (exit code, no first reply in time, or no output for too long), the agent's last output in a terminal block, and a note that Retry resends the last message. Actions: `Open model settings`, `Retry`.
- `interrupted`: title `Your message was interrupted`, why (Sigo or the computer restarted), the unanswered message as a quote, and a note that the Bot does not rerun it on its own because it may have run tools. Actions: `Dismiss`, `Retry`.
- Resolved cards collapse to `You retried the message` (or `Retried on iPhone`); a card whose message was superseded turns stale with `a newer message already went through`.

## Rationale

- The owner learns that a Bot cannot answer before they type, and the fix sits where the reply would have been. A failed turn in the conversation would only be noise.
- One readiness vocabulary across header, composer, settings, and New Bot makes the state readable at a glance without opening settings.
- Showing readiness per coding plan lets the owner choose a plan that works now, or choose one they are about to install, without a scan button.

## Superseded old decisions

- The settings copy `Models and credentials`, `Brain model slot`, `BYOK API key`, `Subscription CLI`, `Hosted`, and the `Scan CLIs` button are replaced by the `Bot model` section above.
- The New Bot dialog's agent mention inside the computer card ([0052](./0052-bot-create.md)) moves to the `Bot model` line.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: [`DeskBotChat`](../DeskBotChat.dc.html) (`model`, `turn`, `panel=settings`), [`DeskBotNew`](../DeskBotNew.dc.html) (`model`), [`IOSBotChat`](../IOSBotChat.dc.html) (`model`, `turn`, `sheet=settings`), and [`BotDecisionCard`](../BotDecisionCard.dc.html) (`cause`).
