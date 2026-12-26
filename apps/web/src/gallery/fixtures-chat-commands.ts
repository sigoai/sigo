import {
  ChatCommandKind,
  ChatCommandsProblemReason,
  ChatCommandSource,
} from "@sigo/daemon-protocol";

// oxlint-disable-next-line sigo/no-test-doubles -- The Gallery is a development page; production bundles leave it out.
import type { FakeStatus } from "../ui/testing/fake-chat.ts";
import { GALLERY_CHAT_STATUS } from "./fixtures-chat.ts";

// What the agents list for the `/` and `$` menu of the ChatComposer board.

const { COMMAND, SKILL } = ChatCommandKind;
const { BUILTIN, PERSONAL, PLUGIN, PROJECT, SYSTEM } = ChatCommandSource;

const listed = (name: string, description: string, source: ChatCommandSource, hint = "") => ({
  name,
  description,
  hint,
  kind: source === BUILTIN ? COMMAND : SKILL,
  source,
});

const CLAUDE_COMMANDS = [
  listed("/deploy", "Ship the current branch to staging, then to production", PROJECT),
  listed("/design-board", "Create or edit a design board", PROJECT, "[board]"),
  listed("/design-review", "Compare the built screen with its board", PROJECT),
  listed("/verify-mobile", "Check a change on a phone", PROJECT, "[device]"),
  listed("/clear", "Start a new conversation", BUILTIN),
  listed("/compact", "Clear the history but keep a summary", BUILTIN, "[instructions]"),
  listed("/model", "Set the AI model for Claude Code", BUILTIN),
  listed("/resume", "Go back to an earlier conversation", BUILTIN),
  listed("/review", "Review a pull request", BUILTIN, "[pull request]"),
  listed("/status", "Show the version, the account and what is connected", BUILTIN),
  listed("/deep-research", "Research a question across many sources", PERSONAL, "[question]"),
  listed("/eli5", "Explain it in plain words", PERSONAL, "[topic]"),
  listed("/caveman:caveman", "Answer in fewer words, in caveman mode", PLUGIN, "[level]"),
  listed("/caveman:caveman-review", "Review a change in one line per finding", PLUGIN),
];

const CODEX_COMMANDS = [
  listed("$deploy", "Ship the current branch to staging, then to production", PROJECT),
  listed("$design-board", "Create or edit a design board", PROJECT),
  listed("$design-review", "Compare the built screen with its board", PROJECT),
  listed("$verify-mobile", "Check a change on a phone", PROJECT),
  listed("/compact", "summarize conversation to prevent hitting the context limit", BUILTIN),
  listed("/diff", "show git diff (including untracked files)", BUILTIN),
  listed("/model", "choose what model and reasoning effort to use", BUILTIN),
  listed("/new", "start a new chat during a conversation", BUILTIN),
  listed("/permissions", "choose what Codex is allowed to do", BUILTIN),
  listed("/review", "review my current changes and find issues", BUILTIN),
  listed("$deep-research", "Research a question across many sources", PERSONAL),
  listed("$skill-creator", "Create or update a skill", SYSTEM),
  listed("$caveman:caveman", "Answer in fewer words, in caveman mode", PLUGIN),
  listed("$caveman:caveman-review", "Review a change in one line per finding", PLUGIN),
];

/** The `/` and `$` menu of the message field (ChatComposer `command` to `skillFilter`): what is typed, and the reply. */
export const GALLERY_CHAT_COMMANDS: readonly {
  readonly agent: "claude" | "codex";
  readonly state: string;
  readonly typed: string;
  /** How often the arrow up is pressed; from the first row it goes to the last. */
  readonly up?: number;
  readonly read: () => unknown;
}[] = [
  { agent: "claude", state: "command", typed: "/", read: () => ({ commands: CLAUDE_COMMANDS }) },
  {
    agent: "claude",
    state: "commandMore",
    typed: "/",
    up: 4,
    read: () => ({ commands: CLAUDE_COMMANDS }),
  },
  {
    agent: "claude",
    state: "commandFilter",
    typed: "/de",
    read: () => ({ commands: CLAUDE_COMMANDS }),
  },
  {
    agent: "claude",
    state: "commandLoading",
    typed: "/",
    read: () => new Promise(() => undefined),
  },
  {
    agent: "claude",
    state: "commandNone",
    typed: "/dpl",
    read: () => ({ commands: CLAUDE_COMMANDS }),
  },
  {
    agent: "claude",
    state: "commandFailed",
    typed: "/",
    read: () => ({
      problem: {
        reason: ChatCommandsProblemReason.FAILED,
        text: "Claude Code did not answer in time.",
      },
    }),
  },
  { agent: "codex", state: "command", typed: "/", read: () => ({ commands: CODEX_COMMANDS }) },
  {
    agent: "codex",
    state: "commandMore",
    typed: "/",
    up: 4,
    read: () => ({ commands: CODEX_COMMANDS }),
  },
  { agent: "codex", state: "skill", typed: "$", read: () => ({ commands: CODEX_COMMANDS }) },
  {
    agent: "codex",
    state: "skillFilter",
    typed: "Compare it with the board, use $de",
    read: () => ({ commands: CODEX_COMMANDS }),
  },
];

export const GALLERY_CHAT_SETTINGS = {
  claude: GALLERY_CHAT_STATUS.settings?.slice(0, 2),
  codex: [
    { id: "model", name: "Model", value: "GPT-6.2-Sol" },
    { id: "effort", name: "Effort", value: "high" },
    { id: "permissions", name: "Permissions", value: "Default permissions" },
  ],
} satisfies Record<string, FakeStatus["settings"]>;
