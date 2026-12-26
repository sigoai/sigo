import { AGENT_COMMAND_KIND, AGENT_COMMAND_SOURCE } from "@sigo/commands/agent";

import {
  type ChatAgent,
  type ChatCommand,
  type ChatDetail,
  type ChatFileChange,
  type ChatLine,
  type ChatNotice,
  type ChatPanel,
  type ChatPhase,
  type ChatRequest,
  type ChatRow,
  type ChatSpan,
  type ChatStatus,
  type ChatStep,
  type ChatView,
  type ChatWorkItem,
  LINE,
  STEP,
  WORK,
} from "../chat-state.ts";

// Pieces of a chat as the computer sends them, for fixtures and tests.

/** 9 December 2026, 8:52 where the test runs. */
export const AT = new Date(2026, 11, 9, 8, 52).getTime();

const row = (id: string, kind: ChatRow["kind"], extra: Partial<ChatRow> = {}): ChatRow => ({
  id,
  at: AT,
  kind,
  end: null,
  opens: false,
  ...extra,
});
export const you = (id: string, text: string, images: readonly string[] = []) =>
  row(id, { case: "you", value: { text, images, command: false, sendId: "" } });
/** A command, and in its detail what it printed. */
export const ran = (id: string, text: string) =>
  row(id, { case: "you", value: { text, images: [], command: true, sendId: "" } }, { opens: true });
export const reply = (id: string, text: string, end: ChatRow["end"] = null) =>
  row(id, { case: "reply", value: { text } }, { end });
export const notice = (id: string, text: string, tone: ChatNotice["tone"] = "plain", code = "") =>
  row(id, { case: "notice", value: { text, code, tone } });
export const agent = (id: string, value: Partial<ChatAgent>) =>
  row(
    id,
    { case: "agent", value: { name: "", task: "", line: "", state: WORK.done, ...value } },
    { opens: true },
  );
export const steps = (id: string, line: string, problem = "", running = false) =>
  row(id, { case: "steps", value: { line, problem, running, step: null } }, { opens: true });

export const step = (id: string, extra: Partial<ChatStep>): ChatStep => ({
  id,
  kind: STEP.command,
  verb: "Ran",
  subject: "",
  note: "",
  problem: "",
  added: 0,
  removed: 0,
  state: WORK.done,
  durationMs: 0,
  opens: true,
  ...extra,
});
export const single = (id: string, one: ChatStep) =>
  row(id, {
    case: "steps",
    value: { line: "", problem: "", running: one.state === WORK.running, step: one },
  });

export const line = (text: string, number = 0, kind: ChatLine["kind"] = LINE.plain): ChatLine => ({
  text,
  number,
  kind,
});
export const file = (path: string, added: number, removed: number): ChatFileChange => ({
  path,
  file: `/Users/ada/sigo/${path}`,
  added,
  removed,
  lines: [],
});
export const detail = (extra: Partial<ChatDetail>): ChatDetail => ({
  steps: [],
  lines: [],
  text: "",
  foot: "",
  file: "",
  line: 0,
  diff: false,
  ...extra,
});

/** One of the agent's own commands. */
export const command = (
  name: string,
  description: string,
  hint = "",
  extra: Partial<ChatCommand> = {},
): ChatCommand => ({
  name,
  description,
  hint,
  aliases: [],
  kind: AGENT_COMMAND_KIND.command,
  source: AGENT_COMMAND_SOURCE.builtin,
  ...extra,
});

export const item = (
  id: string,
  text: string,
  state: ChatWorkItem["state"] = "unspecified",
  since = 0,
): ChatWorkItem => ({
  id,
  text,
  state,
  since,
});

export const request = (
  questions: readonly Partial<ChatRequest["questions"][number]>[],
  extra: Partial<ChatRequest> = {},
): ChatRequest => ({
  id: "ask-1",
  about: "",
  command: "",
  files: [],
  questions: questions.map((question, index) => ({
    id: `q${index + 1}`,
    text: "",
    several: false,
    options: [],
    ownWords: true,
    ...question,
  })),
  ...extra,
});
export const options = (...labels: readonly (string | readonly [string, string])[]) =>
  labels.map((label, index) =>
    typeof label === "string"
      ? { id: `o${index + 1}`, label, description: "" }
      : { id: `o${index + 1}`, label: label[0], description: label[1] },
  );

export const span = (text: string, extra: Partial<ChatSpan> = {}): ChatSpan => ({
  text,
  color: null,
  background: null,
  style: { bold: false, dim: false, underline: false },
  inverse: false,
  ...extra,
});
export const dim = (text: string) =>
  span(text, { style: { bold: false, dim: true, underline: false } });
export const bold = (text: string) =>
  span(text, { style: { bold: true, dim: false, underline: false } });
/** A line without parts is empty; the cursor is hidden unless `extra` has a screen of its own. */
export const panel = (
  lines: readonly (string | readonly ChatSpan[])[],
  extra: Partial<ChatPanel> = {},
): ChatPanel => ({
  id: "panel-1",
  screen: {
    lines: lines.map((parts) => ({ spans: typeof parts === "string" ? [span(parts)] : parts })),
    cursorLine: -1,
    cursorColumn: 0,
  },
  keys: [],
  link: "",
  title: "",
  text: "",
  secret: false,
  ...extra,
});

export const PHASE = {
  idle: (suggestion = ""): ChatPhase => ({ case: "idle", value: { suggestion } }),
  working: (words: string, since: number): ChatPhase => ({
    case: "working",
    value: { line: words, since },
  }),
  asking: (asked: ChatRequest): ChatPhase => ({ case: "asking", value: { request: asked } }),
  panel: (shown: ChatPanel): ChatPhase => ({ case: "panel", value: shown }),
  notStarted: { case: "notStarted", value: { example: 'Try "fix lint errors"' } } as ChatPhase,
  unavailable: (text: string, shown: ChatPanel | null = null): ChatPhase => ({
    case: "unavailable",
    value: { text, panel: shown },
  }),
};

const SETTINGS: ChatStatus["settings"] = [
  { id: "model", name: "Model", value: "Opus 5.6", waiting: "", problem: "" },
  { id: "effort", name: "Effort", value: "High", waiting: "", problem: "" },
  { id: "permissions", name: "Permissions", value: "Ask before edits", waiting: "", problem: "" },
];

export const status = (phase: ChatPhase, extra: Partial<ChatStatus> = {}): ChatStatus => ({
  phase,
  tasks: null,
  background: null,
  queued: [],
  settings: SETTINGS,
  limits: null,
  answered: null,
  ...extra,
});
export const view = (
  shown: ChatStatus | null,
  extra: Partial<ChatView> = {},
  mayType = true,
): ChatView => ({
  connection: "live",
  state: shown && {
    agent: "claude",
    agentName: "Claude Code",
    conversation: "c1",
    older: false,
    status: shown,
    mayType,
    clock: 0,
  },
  sent: [],
  answeredHere: null,
  ...extra,
});
