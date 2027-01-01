---
status: accepted (amended by ADR-0087 and ADR-0098)
---

# Product Positioning: AI Workbench, Not ADE

> Amended 2027-01-01 by [ADR-0133](./0133-a-bot-is-a-personal-agent-with-hands.md): a Bot is the first place a person turns to in Sigo. Not implemented yet.

> Amended by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md) and [ADR-0098](./0098-web-workbench-through-the-relay.md): users run and supervise coding agents in `herdr-core` terminals on their own computers and continue that work from the Desktop app, Mobile, or a browser. The Web workbench is decided but not yet shipped.

Date: 2026-12-11. This supersedes the "ADE" positioning stated in [ADR-0012](./0012-chat-view-from-agent-transcripts.md) and in Design Decisions [0021](../design/decisions/0021-pane-card-shell.md)-[0027](../design/decisions/0027-pane-card-tokens.md), and renames the "ADE experience" decision group (0035-0038, 0057).

## Context

Since 2026-11-27, design decisions described Sigo as an "ADE" (agent development environment), where each pane is an agent session object. Meanwhile, top-level docs (README, AGENTS.md, CONTRIBUTING.md, GLOSSARY.md) and the public about page still described Sigo only as remote terminal access across devices. The App Store listing ships as **Sigo: AI Workbench**. The three framings disagreed.

"ADE" reads as an IDE replacement: an editor-centric environment that owns the agent runtime. Sigo does not do that. `herdr-core` owns terminal lifecycle, agents run unmodified in real terminals, and Sigo is where people watch, answer, and steer those agents from any device.

## Decision

- Sigo's product positioning is **AI workbench**: one place to run, supervise, and answer coding agents running in `herdr-core` terminals on your own computers, and to continue that work from the desktop app, a phone, or a browser (amended by [ADR-0098](./0098-web-workbench-through-the-relay.md)).
- Cross-device continuity and access control stay core value propositions, now framed under the AI workbench rather than as the whole product.
- Do not describe Sigo as an "ADE" in docs, UI copy, or store metadata. When referring to other products as a category, say "agent tools" or "AI workbenches".
- The existing term **workbench** for the Desktop app window (see **AI workbench** and **Local workbench** in [GLOSSARY.md](../../GLOSSARY.md)) is unchanged; the window is the surface of the AI workbench.
- Short app names stay `Sigo` (home screen, Dock, `productName`); store listings use `Sigo: AI Workbench`.

## Consequences

- Historical ADRs and design decisions keep their decisions; only the positioning sentence points here.
- New UI copy, marketing pages, and store metadata lead with the AI workbench framing.
