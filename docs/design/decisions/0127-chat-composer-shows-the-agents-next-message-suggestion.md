---
id: 0127
title: "The composer shows the agent's own suggestion for the next message: the empty field holds it in place of its placeholder, Tab takes it, and only Claude Code drafts one"
group: Chat view (decided 2026-12-12)
date: 2026-12-12
---

# 0127 The composer shows the agent's own suggestion for the next message: the empty field holds it in place of its placeholder, Tab takes it, and only Claude Code drafts one

> 2026-12-12, asked for by the owner: "in the terminal many agents show a suggestion for the next turn when a turn ends; why does Chat not?" Do it for Claude Code, and for Codex, Antigravity and the others where they can.

## Background

- **Claude Code drafts the user's next message.** After some turns it draws a guess at what the user will say next, such as `run the tests`, faint in its own input; Tab takes it. It writes the suggestion nowhere else: not in the transcript, a session file or a hook (checked on Claude Code 2.1.346 by driving it in a fresh folder; its feature flag was on). It drafts one only after a turn worth following up, not after every turn; whether the terminal is focused made no difference.
- **The other agents have none.** Codex 0.177 keeps its fixed `Ask Codex to do anything` after a turn, and Antigravity 1.5.29 shows a mode tip in its input; neither has a next-message suggestion. Claude Code's `Try "fix lint errors"` in a new conversation is an example, not a suggestion about the conversation.
- **Chat could not see it.** Chat reads the agent's records, and the suggestion is only on screen.

> 2026-12-25, asked for by the owner: the `Try "…"` example shows in Chat too. In a conversation that has not started, the empty field holds it word for word, in the placeholder's color, on Desktop, Web and phones. It stays an example: Tab does not take it, as in Claude Code's own field, screen readers still hear `Message Claude Code`, and it goes with the first message. The Host daemon now reads the screen with its styles (ADR-0102), so it tells a draft from quiet text: dim in Claude Code's dark theme, gray in its light one.

Boards: [ChatComposer](../ChatComposer.dc.html), [ChatThread](../ChatThread.dc.html).

## Decision

- **The empty field shows the suggestion in place of its placeholder**, in the placeholder's color, where `Message Claude Code` would be. Nothing else marks it, as in Claude Code's own input; screen readers hear `Press Tab to use the suggestion`.
- **Tab takes it into the draft**, with the caret at its end, to send as it is or edit first. Tab does nothing to a draft the user has started, and Enter on an empty field still sends nothing.
- **It is for the next message only.** It shows while the agent is free (not working and not asking), and goes as soon as a message is on its way, the agent starts working, or anything new reaches the conversation; the next suggestion is read for the next turn.
- **Companion reads it off the screen.** After the agent comes free, Chat asks a few times over about a minute and stops at the first suggestion. Companion takes the single line between the rules of Claude Code's input box; a draft over several lines, a dialog in place of the input, and the `Try "…"` example are not suggestions. Reading needs only what viewing the terminal needs.
- **Only Claude Code is asked.** Chat does not ask for any other agent, and Companion answers none for them.

## Rationale

- The suggestion is the agent's, so Chat shows it where the agent does and takes it the way the agent does: the same key, no new control.
- Screen text has no styles, so a draft the user left in the terminal's input reads like a suggestion. That is rare while Chat is shown, and harmless: Chat clears the agent's input before it types a message, so showing the draft is the only way it is not lost.

## Not decided here

- The mobile composer: it has no Tab, so taking a suggestion there needs its own control.
- Telling a draft from a suggestion by its faint style, which needs a styled screen read from core.
- Suggestions for agents that add one later; Chat asks only Claude Code until one does.

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Unit tests cover the screen parsing in `contexts/conversations` and the field in `apps/web`; the real-core Chat spec drives a stand-in that draws the input box.
