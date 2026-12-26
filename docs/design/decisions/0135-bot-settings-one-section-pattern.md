---
id: 0135
title: "Bot settings: a compact identity row, one section pattern, one model list that shows only what needs fixing, real controls, brand glyphs, and an Advanced section"
group: Bots (decided 2026-12-14)
date: 2026-12-14
---

# 0135 Bot settings: a compact identity row, one section pattern, one model list that shows only what needs fixing, real controls, brand glyphs, and an Advanced section

> Partly superseded by [0205](./0205-a-bot-is-one-calm-conversation.md) (2026-12-26): no Model, Working alone or Connected section. The one section pattern stays.

> 2026-12-14, asked for by the owner: after [0134](./0134-light-palette-grouped-surfaces-and-airy-chat.md) only the colours of Bot settings had changed, and the panel still looked stiff. Board: [DeskBotChat](../DeskBotChat.dc.html) `panel=settings`. Builds on [0132](./0132-add-provider-flow-and-models-page.md) (one Bot model list) and [0133](./0133-unified-flat-right-rail-and-bot-home.md) (44px header).

## Background

The Settings view was a long stack of boxes. A large centred avatar filled the top of the panel. The model section had mode tabs that overflowed the panel, plus a "Ready" line under every option. Every section's header had its own style (pill buttons in some, captions in others), and empty states were separate grey boxes. An on/off setting was an "On" text button, and connected services used letter tiles.

## Decisions

- **Header and identity.** The 44px header holds Back, "Settings" and Close. Under it is one row: the Bot mark at 28px with no tile, the name, where it runs, and a `…` menu holding Pause and Delete Bot.
- **One section pattern.** Every section has a 13px semibold label, an optional one-line 12px `fg-subtle` description, and a `surface-group` group with dividers inset 12px on both sides. There are 24px between sections and 8px from label to group. Rows are 44px, or 48px with a second line. Section actions are quiet text buttons, never pills.
- **Bot model is one list.** Each row is a bare mark, the name, and a second line ("Coding plan" or "API key ••••4f2a"). A status dot and a single fix action (Sign in, Install guide, Replace key, in accent) appear only when a row is not ready; ready is the default and is not repeated. The selected row has a check, and a selected API key also shows its Model menu. The list ends with "Add provider…". The footnote is one line: "Routines use the same model." This shortens the footnote in 0132: readiness updates on its own, and where keys are stored is said in the Add provider flow.
- **Real controls.** Mute routine notifications is a Switch. Delegated answers is a value menu with a one-line description of the chosen level. Guardrails is one chevron row ("4 active") that opens the list.
- **Empty states are rows.** "No routines yet" and "None yet" are quiet rows inside their groups, each with its action, not separate boxes.
- **Brand glyphs, no tiles.** Coding plans use the agents' marks. Providers (Anthropic, OpenAI, Gemini) and services (GitHub, Linear, Sentry, Slack) use monochrome 16px glyphs in `fg` ([0042](./0042-brand-mark-halftone-s.md) allows brand marks). A connected service shows a green dot, the account and a chevron; one that is not connected shows "Connect". The storage note ("Stored encrypted …") is the section description.
- **Order by how often things change.** Bot model, Autonomy, Triggers and automations, Connected services, then Advanced (Remote MCP servers, Runtime environment).
- **Text buttons have two tiers.** Accent is only for fixing a model's readiness; every other action (Add routine, Connect, Add server, Move…) is `fg-muted`.

## Superseded old decisions

- [0132](./0132-add-provider-flow-and-models-page.md): the multi-line model footnote, superseded by the one-line footnote above.
- [0051](./0051-bot-home-and-sidebar.md) / [0079](./0079-bot-session-card.md): the centred avatar header on the Settings view, superseded by the compact identity row.

## Corresponding check rules

Pending check: design review against DeskBotChat `panel=settings`. The Linear, Sentry and Slack glyphs were drawn on the board without the official files; replace them with the official SVGs before release.
