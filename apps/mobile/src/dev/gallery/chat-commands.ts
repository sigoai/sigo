// The `/` and `$` lists of the IOSChat board, as the Host daemon sends them.
import type { ChatCommandList } from "@sigo/conversations/client";
import {
  ChatCommandKind,
  ChatCommandSchema,
  ChatCommandSource,
  createProto,
} from "@sigo/daemon-protocol";

type Sample = readonly [
  name: string,
  source: ChatCommandSource,
  description: string,
  hint?: string,
];

const { PROJECT, BUILTIN, PERSONAL, PLUGIN, SYSTEM } = ChatCommandSource;

function commandList(samples: readonly Sample[]): ChatCommandList {
  return {
    status: "listed",
    commands: samples.map(([name, source, description, hint = ""]) =>
      createProto(ChatCommandSchema, {
        name,
        source,
        description,
        hint,
        kind: source === BUILTIN ? ChatCommandKind.COMMAND : ChatCommandKind.SKILL,
      }),
    ),
  };
}

/** What the agents list on the IOSChat board. */
export const COMMAND_LISTS = {
  claude: commandList([
    ["/deploy", PROJECT, "Ship the current branch to staging, then to production"],
    ["/design-board", PROJECT, "Create or edit a design board", "[board]"],
    ["/design-review", PROJECT, "Compare the built screen with its board"],
    ["/verify-mobile", PROJECT, "Check a change on a phone", "[device]"],
    ["/clear", BUILTIN, "Start a new conversation"],
    ["/compact", BUILTIN, "Clear the history but keep a summary", "[instructions]"],
    ["/model", BUILTIN, "Set the AI model for Claude Code"],
    ["/resume", BUILTIN, "Go back to an earlier conversation"],
    ["/review", BUILTIN, "Review a pull request", "[pull request]"],
    ["/status", BUILTIN, "Show the version, the account and what is connected"],
    ["/deep-research", PERSONAL, "Research a question across many sources", "[question]"],
    ["/eli5", PERSONAL, "Explain it in plain words", "[topic]"],
    ["/caveman:caveman", PLUGIN, "Answer in fewer words, in caveman mode", "[level]"],
    ["/caveman:caveman-review", PLUGIN, "Review a change in one line per finding"],
  ]),
  codex: commandList([
    ["$deploy", PROJECT, "Ship the current branch to staging, then to production"],
    ["$design-board", PROJECT, "Create or edit a design board"],
    ["$design-review", PROJECT, "Compare the built screen with its board"],
    ["$verify-mobile", PROJECT, "Check a change on a phone"],
    ["/compact", BUILTIN, "summarize conversation to prevent hitting the context limit"],
    ["/diff", BUILTIN, "show git diff (including untracked files)"],
    ["/model", BUILTIN, "choose what model and reasoning effort to use"],
    ["/new", BUILTIN, "start a new chat during a conversation"],
    ["/permissions", BUILTIN, "choose what Codex is allowed to do"],
    ["/review", BUILTIN, "review my current changes and find issues"],
    ["$deep-research", PERSONAL, "Research a question across many sources"],
    ["$skill-creator", SYSTEM, "Create or update a skill"],
    ["$caveman:caveman", PLUGIN, "Answer in fewer words, in caveman mode"],
    ["$caveman:caveman-review", PLUGIN, "Review a change in one line per finding"],
  ]),
} as const satisfies Readonly<Record<string, ChatCommandList>>;
