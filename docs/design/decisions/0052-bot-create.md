---
id: 0052
title: "Create a Bot: single-screen dialog, the rest completed in conversation"
group: Bots (decided 2026-12-03)
date: 2026-12-03
---

# 0052 Create a Bot: a single-screen dialog, the rest completed in conversation

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): New Bot asks for a name, `Works on` and `Works with`.

> Amended by [0241](./0241-a-bot-proposes-a-bot.md) (2026-12-30, not implemented yet): a Bot can also be created from a card in the conversation with another Bot. New Bot stays as it is.

## Background

The PRD's original plan made Bot creation one large form that set up identity, repositories, runtime environment, triggers, and guardrails all at once. The goal of this decision is that you can start a conversation as soon as you have given it a name.

## Decision

- **Entry points**: the `+` in the Bots section header, `Cmd+K` "New Bot", and the `+` in the top-right of the phone's Bots page.
- **A single-screen dialog with no steps**, containing only:
  - **Name and avatar**: the halftone avatar is generated automatically and can be swapped with the `"Change avatar"` (`↻`) button; the `Name` field starts pre-filled with a default name (e.g. `Nova`) and auto-focused.
  - **Runs on**: a two-card radiogroup choosing between `Local` and `Cloud computer` (daily quota and default rules in [0054](./0054-cloud-environment-quota.md)):
    - `Local` shows the computer name, online/offline status, and the recommended local coding agent in its note (for example, `"MacBook Pro online · Claude Code"`, or `"<agent> not installed"` when no local CLI is detected). Creating a local Bot remains allowed even when no agent CLI is installed yet.
    - `Cloud computer` shows the plan's daily allowance and remaining time on Pro/Max (`"Pro · 48 min left today"`), or `"Not on Free"` with an inline `"Upgrade to Pro"` link on Free, or locks with an upgrade link when today's quota is used up.
  - **Footer and dismissal**: the footer holds only the primary `Create` button (`Cmd+Enter` on Apple, `Ctrl+Enter` elsewhere; ignored during IME composition). There is no `Cancel` button; the header `×` button and `Esc` close the dialog.
- **What is kept out of the dialog**:
  - **Templates and responsibilities**: removed from the dialog; replaced by first-message starter prompts inside the new Bot conversation.
  - **Agent selector row**: removed from the dialog; the coding agent is shown only in the `Local` card note, using the recommended locally detected agent (falling back to `claude-code`).
  - **File imports**: removed from the dialog; importing `SOUL.md` and `MEMORY.md` lives in the Bot's `Materials` tab (rejecting `AGENTS.md` and other filenames).
  - **Repositories, triggers, guardrails, and delegated-answer level**: configured in conversation or Bot settings.
- **After creation, the user enters the session.** The Bot's first message guides what to take on:
  - A `"New"` separator (`"Just created · running on <computer>"` or `"Just created · running on the cloud computer"`) introduces the opening greeting: `"I am <name>. What should I take on? Pick a starter, or just tell me in your own words."`
  - Three fixed starter buttons (`role="group"`, `aria-label="Starters"`) replace the old template chips: clicking a starter sends it as the first user message and permanently hides the starters; users can also ignore starters and describe the job in their own words.
  - One guardrails summary line states: `"Two guardrails are on by default: merging to main needs your approval, and stop at login or 2FA."` with a `"View"` action that opens Bot settings to Guardrails.
- **Avatar**: borrows the halftone language of the brand mark. Each Bot gets a unique halftone circle with one accent color. This applies only to Bot avatars; the brand mark ([0042](./0042-brand-mark-halftone-s.md)) itself is unchanged. No cartoon characters ([0019](./0019-icons-inline-svg-no-emoji.md)).

## Rationale

- The creation barrier is low, and the configuration itself has context: the Bot starts immediately with a name and runtime location, then lets the user pick a starter or state responsibilities in conversation.
- Moving `SOUL.md` / `MEMORY.md` import to Bot `Materials` and folding the detected agent into the `Local` card note keeps the creation dialog focused and uncluttered.
- Halftone avatars share lineage with the brand, while still distinguishing different Bots, and avoid drifting into a flashy AI aesthetic.

## Superseded old decisions

None. The single-screen large form `DeskBotEditor` and the "list of 24 templates" idea in the SIGO-309 PRD are replaced by this decision.

## Corresponding check rules

Pending check: none yet; relies on design review. Board: [`DeskBotNew`](../DeskBotNew.dc.html).

## Revision

- 2026-12-11 (SIGO-641 / SIGO-645): Aligned with the current [`DeskBotNew`](../DeskBotNew.dc.html) board — removed template chips, `"What it is responsible for"`, the standalone Agent row, the dialog file-import link, and the `Cancel` button from the creation dialog. First-message starter prompts replace templates, `SOUL.md` / `MEMORY.md` import moved to Bot `Materials`, and the detected coding agent is displayed only in the `Local` card note.
- 2026-12-27 (SIGO-1327, [ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md)): Removed the time limit of a task session. The Bot is woken for a long one and decides, so the guardrails summary names two guardrails.
