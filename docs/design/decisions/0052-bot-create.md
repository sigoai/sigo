---
id: 0052
title: "Create a Bot: single-screen dialog, the rest completed in conversation"
group: Bots (decided 2026-12-03)
date: 2026-12-03
---

# 0052 Create a Bot: a single-screen dialog, the rest completed in conversation

## Background

The PRD's original plan made Bot creation one large form that set up identity, repositories, runtime environment, triggers, and guardrails all at once. The goal of this decision is that you can start a conversation as soon as you have given it a name.

## Decision

- **Entry points**: the `+` in the Bots section header, `⌘K` "New Bot", and the `+` in the top-right of the phone's Bots page.
- **A single-screen dialog with no steps**, containing:
  - Template buttons: Issue → PR, Sentry hotfix, PR acceptance, blank. One tap auto-fills the name and responsibilities. No separate template library.
  - Name and avatar: the avatar is generated automatically and can be swapped with ↻.
  - "What it is responsible for": optional.
  - Runs on: local machine / cloud environment (details in [0054](./0054-cloud-environment-quota.md)).
  - Agent: defaults to the agent detected on the local machine, collapsed into one line, and expands only when "Change" is clicked.
  - A "Import from file" link in the corner, which can import `SOUL.md`, `MEMORY.md`, and `AGENTS.md`.
- **The dialog does not include** repositories, triggers, guardrails, or the delegated-answer level.
- **After creation, the user enters the session.** The Bot's first message guides configuration:
  - Items are configured one by one through settings cards. The repository defaults to the repo where the current Project lives; the template decides which connected services to ask about first.
  - One line of text states "3 guardrails enabled by default · View". These 3 are: forbidding merges to the main branch without human approval, pausing when login or 2FA is required, and a maximum duration for a single run.
  - Once configuration is complete, the conversation asks whether the user wants to do a trial run first.
- **Avatar**: borrows the halftone language of the brand mark. Each Bot gets a unique halftone circle with one accent color. This applies only to Bot avatars; the brand mark ([0042](./0042-brand-mark-halftone-s.md)) itself is unchanged. No cartoon characters ([0019](./0019-icons-inline-svg-no-emoji.md)).

## Rationale

- The creation barrier is low, and the configuration itself has context: the Bot knows its own responsibilities and asks for what is missing. This is easier than users guessing what to fill in on a form.
- Halftone avatars share lineage with the brand, while still distinguishing different Bots, and avoid drifting into a flashy AI aesthetic.

## Superseded old decisions

None. The single-screen large form `DeskBotEditor` and the "list of 24 templates" idea in the SIGO-309 PRD are replaced by this decision.

## Corresponding check rules

Pending check: none yet; relies on design review. Board: [`DeskBotNew`](../DeskBotNew.dc.html).
