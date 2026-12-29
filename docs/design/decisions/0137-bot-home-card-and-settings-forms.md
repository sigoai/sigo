---
id: 0137
title: "Bot home is a card again with no Home title, the settings gear sits in its corner, thin scrolling, and Bot settings forms with labels, value rows, and confirmed deletes"
group: Visual (decided 2026-12-14)
date: 2026-12-14
---

# 0137 Bot home is a card again with no Home title, the settings gear sits in its corner, thin scrolling, and Bot settings forms with labels, value rows, and confirmed deletes

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): the settings of a Bot are one short list of rows without section headings.

> Amended by [0233](./0233-a-routine-has-a-page-and-each-time-a-conversation.md) (2026-12-29): the row of a Routine opens its page, not its editor, and the signature fields of a webhook are always in sight.

> 2026-12-14. Revises [Decision 0133](./0133-unified-flat-right-rail-and-bot-home.md) (the 44px Bot home header with its "Home" title), [Decision 0134](./0134-light-palette-grouped-surfaces-and-airy-chat.md) (restores Bot home's own region, which the unified right rail had dropped) and [Decision 0135](./0135-bot-settings-one-section-pattern.md) (the identity row in Settings, "Bot model is one list", and "Runtime environment").

## Background

After the unified right rail, Bot home sat flat on the ground with no edge, so nothing showed where the conversation ended and Bot home began, though the boundary could still be dragged to resize. Its header said "Home" right above a large Bot identity that already says which Bot this is. The body scrolled with the system scrollbar, which took width from the content and made it look squeezed. In Settings, the model could only be chosen by provider, routine rows had small pencil and trash icons and deleted without asking, the routine form leaned on placeholders instead of labels and asked for cron, and connector access was a bare Off / Read / Write.

## Decisions

- **Bot home is a card.** Under an empty 44px title-bar row (it still drags the window and leaves room for the pinned top-right toggle) Bot home is a `surface-card` card with `radius-panel`, a 0.5px `line-hair` ring and `elevation-rest`, drawn like the Bot conversation card. It sits 6px from the window's right and bottom edges, like the conversation card, and 2px in from the rail edge, so the gap between the two cards is 8px. The resize handle keeps its place on the rail edge; its hover line fills the 2px of the gap that belongs to the rail, flush with the card and as tall as it.
- **No "Home" title; the gear sits in the card's corner.** The identity (mark, name, status, Tasks | Materials) stays centred. The settings gear is a 28px icon button 8px from the card's top-right corner and does not scroll. Settings and the document editor show a 44px bar at the top of the card: Back, the title, and their actions (`⋯` with Pause and Delete for Settings; Save for a document). The identity row in Settings is gone: the card bar's `⋯` holds Pause and Delete, and where the Bot runs is the "Runs on" row under Advanced.
- **Thin scrolling.** The card body uses a 6px capsule thumb shown only while the pointer is inside, on a stable gutter. The visible thumb aligns with the outer Right rail edge per the shared [sidebar scrollbar alignment](./0133-unified-flat-right-rail-and-bot-home.md#sidebar-scrollbar-alignment). The card body keeps its 12px content inset.
- **Toasts keep clear of an open rail.** While a docked right rail (Bot home or Files) is open, bottom-right toasts sit left of it, over the work area: the rail is where the user just acted, and a toast there would cover its next control. In the narrow overlay drawer, toasts stay at the window's corner.
- **Model is three value rows.** Provider (coding plans, then API keys, each with its readiness, then Add provider…), Model, and Thinking, each a label on the left and a quiet value menu on the right. Provider's second line carries the readiness and, when something needs fixing, the one fixing action. Model and Thinking stay disabled until the provider is ready. "Default" means the coding agent's own setting. Built 2026-12-15: the Bot's model target carries the coding plan's model id (`default` passes no model flag; the IDs stored before, such as `claude-sonnet-4-5`, read as Default) and an optional thinking level `effort`, which Claude Code and Antigravity get as `--effort` and Codex as `-c model_reasoning_effort`. The choices are the ones Chat reads on the Bot's computer. API keys take no thinking level, so Thinking stays disabled for them.
- **Routines are rows you open.** A routine row opens its editor. It shows the schedule in local time ("Weekdays at 09:00"), a `⋯` menu (Edit, Delete…) and an on/off Switch. Add routine moves to the section head once routines exist; with none, the quiet row from 0135 holds it.
- **Deleting a routine always asks.** Delete… in the menu and Delete in the editor open one confirmation: "Delete "{name}"? The Bot stops running it. This can't be undone.", confirmed with a destructive "Delete routine". Nothing is deleted without it.
- **Forms have visible labels.** Every field in a Bot settings form has a label above it (`text-label`, `fg-muted`); placeholders never stand in for labels. Inputs and selects are 30px with `radius-inner` and a hairline ring. Schedules offer presets (every day, every weekday, every Monday, every few minutes) with a local time, and cron only as "Custom". Webhook signature checks are a closed "Verify signatures (optional)" disclosure. The notification cooldown reads "At most every N min". The routine model-slot select is gone from the form; the stored value is kept.
- **Connector access says what the Bot can do.** Access is a segmented control "No access | Read | Read and write". At Read and write, an "Auto-approve own writes" Switch appears with "External sends still need your approval". A connected row's second line is the account and the access. Connect leads with "Connect with {service}"; an API token is behind "Use an API token instead".

## Superseded old decisions

- [Decision 0133](./0133-unified-flat-right-rail-and-bot-home.md): the "Home" title in Bot home's 44px header. The header row stays, empty.
- [Decision 0135](./0135-bot-settings-one-section-pattern.md): the identity row under the Settings header, "Bot model is one list", the routine row's edit and delete icons, and the name "Runtime environment" (now "Runs on").

## Corresponding check rules

- `bot-home-right-rail.test.tsx` checks the empty title-bar row, the gear inside the card, no "Home" heading, the Settings and document bars inside the card, and the contents of the scrollable body.
- `triggers-and-automations-section.test.tsx` checks that a delete needs confirmation and that a row opens its editor; `routine-schedule.test.ts` checks the local-time presets against UTC cron.
- `connector-service-rows.test.tsx` checks the access levels. The own-write Switch is gone ([ADR-0110](../../adr/0110-connectors.md)).
- `bot-model-settings.test.tsx` checks the Provider, Model and Thinking rows, the fix on the Provider row, and that Model and Thinking wait for a ready provider; `subscription-cli-provider.test.ts` checks the launch flags of a thinking level.
- Pending check: the card geometry and the handle line rely on Gallery baselines and design review.
