import { AGENT_COMMAND_KIND, AGENT_COMMAND_SOURCE } from "@sigo/commands/agent";

import { type ChatCommand, type ChatCommands, COMMANDS_PROBLEM } from "../chat-state.ts";
import { command } from "./chat-samples.ts";

// The `/` and `$` lists of the ChatComposer board, as the Host daemon sends them.

type Source = keyof typeof AGENT_COMMAND_SOURCE;
type Sample = readonly [name: string, source: Source, description: string, hint?: string];

/** An entry of `source`: the agent's own are commands, all others are skills. */
export const entry = ([name, source, description, hint]: Sample): ChatCommand =>
  command(name, description, hint, {
    kind: source === "builtin" ? AGENT_COMMAND_KIND.command : AGENT_COMMAND_KIND.skill,
    source: AGENT_COMMAND_SOURCE[source],
  });
export const listed = (...samples: readonly Sample[]): ChatCommands => ({
  commands: samples.map(entry),
  problem: null,
});
export const notListed = (
  text: string,
  reason: NonNullable<ChatCommands["problem"]>["reason"] = COMMANDS_PROBLEM.failed,
): ChatCommands => ({
  commands: [],
  problem: { reason, text },
});

export const COMMAND_LISTS = {
  claude: listed(
    ["/clear", "builtin", "Start a new conversation"],
    ["/compact", "builtin", "Clear the history but keep a summary", "[instructions]"],
    ["/model", "builtin", "Set the AI model for Claude Code"],
    ["/resume", "builtin", "Go back to an earlier conversation"],
    ["/review", "builtin", "Review a pull request", "[pull request]"],
    ["/status", "builtin", "Show the version, the account and what is connected"],
    ["/caveman:caveman", "plugin", "Answer in fewer words, in caveman mode", "[level]"],
    ["/caveman:caveman-review", "plugin", "Review a change in one line per finding"],
    ["/deep-research", "personal", "Research a question across many sources", "[question]"],
    ["/eli5", "personal", "Explain it in plain words", "[topic]"],
    ["/deploy", "project", "Ship the current branch to staging, then to production"],
    ["/design-board", "project", "Create or edit a design board", "[board]"],
    ["/design-review", "project", "Compare the built screen with its board"],
    ["/verify-mobile", "project", "Check a change on a phone", "[device]"],
  ),
  codex: listed(
    ["/compact", "builtin", "summarize conversation to prevent hitting the context limit"],
    ["/diff", "builtin", "show git diff (including untracked files)"],
    ["/model", "builtin", "choose what model and reasoning effort to use"],
    ["/new", "builtin", "start a new chat during a conversation"],
    ["/permissions", "builtin", "choose what Codex is allowed to do"],
    ["/review", "builtin", "review my current changes and find issues"],
    ["$skill-creator", "system", "Create or update a skill"],
    ["$deep-research", "personal", "Research a question across many sources"],
    ["$caveman:caveman", "plugin", "Answer in fewer words, in caveman mode"],
    ["$caveman:caveman-review", "plugin", "Review a change in one line per finding"],
    ["$deploy", "project", "Ship the current branch to staging, then to production"],
    ["$design-board", "project", "Create or edit a design board"],
    ["$design-review", "project", "Compare the built screen with its board"],
    ["$verify-mobile", "project", "Check a change on a phone"],
  ),
} as const;
