// Presentation shape of the Chat view, shared by Web, Desktop and Mobile (ADR-0012): what each client's ChatThread
// draws. `toChatEntries` maps conversation entries to it, and is the only place that decides what shows (decision
// 0150); clients draw what it returns. Fixtures write it directly.

/** How much of the agent's process the stream shows (decision 0150): Normal folds runs and hides thinking. */
type ChatView = "normal" | "detailed";

type ChatToolKind = "command" | "file" | "edit" | "search" | "thinking" | "other";
type ChatToolStatus = "running" | "done" | "failed" | "interrupted";

/** A run of text in a tool body line; `match` underlines a search hit, `caption` is a sans group heading. */
interface ChatToolSpan {
  text: string;
  tone?: "plain" | "comment" | "danger" | "match" | "caption" | "key" | "operator" | "string";
}

/** One line of a tool body's code surface, with optional number and diff-sign columns. */
interface ChatToolLine {
  /** Number column; an empty string keeps the column without a number. */
  num?: string | undefined;
  sign?: "+" | "-" | " " | undefined;
  /** Diff hunk header row. */
  hunk?: boolean | undefined;
  parts: readonly ChatToolSpan[];
}

interface ChatToolBlock {
  /** Accessible name of the code surface, such as `Command output`. */
  label: string;
  lines: readonly ChatToolLine[];
  /** Lines the tool produced in all, when more than `lines` holds; names the `Show all` action. */
  total?: number | undefined;
  /** Text of the `Show all` action when the count would mislead, such as for search matches. */
  showAllLabel?: string | undefined;
  /** File the lines come from: the caller may colour them (`renderLines`). */
  path?: string | undefined;
  /** Footer facts; `lead` is red when the tool failed. */
  lead?: string | undefined;
  rest?: string | undefined;
  /** File the footer's `Open file` / `Open diff` action opens in the file peek (decision 0088). */
  open?: ChatToolOpen | undefined;
}

/**
 * A file to open in the file peek: absolute, or relative to the agent's working directory (a Markdown link); the
 * line to show; and whether to open its changes.
 */
interface ChatToolOpen {
  file: string;
  line?: number | undefined;
  diff?: boolean | undefined;
}

/** Tool call row data; the caller maps it from the conversation. */
interface ChatTool {
  id: string;
  kind: ChatToolKind;
  /** What the call did: `Ran`, `Read`, `Edited`, `Searched` once it settles, `Running`… while it runs (decision 0151). */
  label: string;
  /** The command a command call ran, first line only, in monospace after the label. */
  command?: string | undefined;
  /** One-line summary: what the call acted on and its result; an interrupted row ends with `Interrupted`. */
  summary?: string | undefined;
  /**
   * How a failed call failed, `Exit 1` or `File not found`: the only part drawn in danger. It follows the command on
   * a command row and the summary on any other (decision 0151).
   */
  outcome?: string | undefined;
  /** Dot at the row end; omitted for finished thinking, which reports no result. */
  status?: ChatToolStatus | undefined;
  /** `+N −M` on an edit row. */
  counts?: { added: number; removed: number } | undefined;
  /** Started in the background, so it runs on after the turn until its notice (decision 0121). */
  background?: boolean | undefined;
  /** What the background strip says about it (decision 0136); set with `background`. */
  backgroundTask?: ChatBackgroundTask | undefined;
  /** Thinking body: paragraphs of prose. */
  thoughts?: readonly string[] | undefined;
  /** Every other body: one code surface with a footer. */
  block?: ChatToolBlock | undefined;
  defaultExpanded?: boolean | undefined;
}

/** A command or monitor started in the background, as the background strip names it (decision 0136). */
interface ChatBackgroundTask {
  /** What it was started to do: the call's own description, when it has one. */
  description?: string | undefined;
  /** The line under it: the command or the monitor's script, or how it failed. */
  latest: string;
  /** How long it ran, from its call to the notice that ended it. */
  durationMs?: number | undefined;
}

type ChatSubagentStatus = "running" | "done" | "failed" | "interrupted";

/** One tool the subagent used, as a nested line: what it is and its one-line result. */
interface ChatSubagentTool {
  id: string;
  /** What it did, past tense once settled: `Read`, `Ran` (decision 0151). */
  label: string;
  /** The command it ran, first line only, in monospace after the label. */
  command?: string | undefined;
  summary: string;
  status: ChatSubagentStatus;
}

interface ChatSubagent {
  /** The kind of subagent, such as `Explore`. */
  type: string;
  task: string;
  /** Tool count and time, with `Background ·` in front for a background subagent. */
  meta: string;
  /** The tools and time in `meta` as numbers, for the background strip (decision 0136). */
  toolCount?: number | undefined;
  durationMs?: number | undefined;
  status: ChatSubagentStatus;
  background?: boolean | undefined;
  /** While it runs: its latest action, a verb and what it acts on. */
  activity?: { verb: string; subject: string } | undefined;
  /** A background subagent's finish: when, and the id of the notice that holds its result. */
  finished?: { time?: string | undefined; notice: string } | undefined;
  tools: readonly ChatSubagentTool[];
  result?: string | undefined;
  defaultExpanded?: boolean | undefined;
}

/** One task of the agent's plan; `text` names it, or reads "Task #3" when the record that named it is not loaded. */
interface ChatPlanTask {
  readonly key: string;
  readonly text: string;
  /** How it reads while the agent works on it ("Running pnpm check"), when the agent says. */
  readonly active?: string | undefined;
  readonly status: "pending" | "in_progress" | "completed";
}

/** One file a turn edited, with its line counts; `open` shows its changes in the file peek. */
interface ChatChangedFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly open?: ChatToolOpen | undefined;
}

/** Body text span: strings are plain text; `{ code }` is inline code (monospace, subtle background, `accent` text). */
type ChatSpan = string | { code: string };

type ChatEntry =
  /** Separator at conversation switches (`/clear`, resume), e.g., "New conversation · 10:12". */
  | { kind: "separator"; id: string; label: string; time?: string | undefined }
  /**
   * `time` (`HH:MM`) shows with Copy when the message is hovered or focused (decision 0102). `queued`: sent while the
   * agent worked and not yet in its transcript, drawn dimmed with `Queued` (decision 0117).
   */
  | {
      kind: "user";
      id: string;
      text: string;
      time?: string | undefined;
      queued?: boolean | undefined;
    }
  | { kind: "agent"; id: string; spans: readonly ChatSpan[] }
  /** Agent prose as Markdown source, drawn by the caller's `renderMarkdown` (plain text without it). */
  /**
   * `answer`: a finished turn's answer, which shows its time and Copy on hover; the steps of a turn do not (decision
   * 0102). `worked`: how long the turn took, after the time on its last answer (decision 0150).
   */
  | {
      kind: "markdown";
      id: string;
      text: string;
      time?: string | undefined;
      answer?: boolean;
      worked?: string | undefined;
    }
  /** A slash or `!` command the user ran, as typed, with everything it printed (decisions 0089, 0150). */
  | {
      kind: "command";
      id: string;
      command: string;
      output?: string | undefined;
      time?: string | undefined;
    }
  /**
   * A quiet row for something the agent was told, such as a background task finishing (decision 0089). A background
   * subagent's finish adds `detail` after the text and a two-line `preview` of its result.
   */
  | {
      kind: "notice";
      id: string;
      text: string;
      /** The command a hook ran, drawn in monospace after the text (decision 0151). */
      command?: string | undefined;
      detail?: string | undefined;
      preview?: string | undefined;
      tone: "done" | "failed" | "stopped" | "hook" | "blocked";
      time?: string | undefined;
    }
  /** A subagent the agent started, with its nested tools and result (decision 0089). */
  | { kind: "subagent"; id: string; agent: ChatSubagent }
  /**
   * Context compaction boundary (decision 0089): collapsed divider that expands to the kept summary; `tokens` is the
   * context size before it, when the agent records it (decision 0150).
   */
  | {
      kind: "compaction";
      id: string;
      text: string;
      time?: string | undefined;
      tokens?: number | undefined;
    }
  /**
   * A run of calls between two of the agent's messages (decision 0150). `fold`: it shows as one group line that opens
   * to its rows (decision 0101); otherwise each call is its own row.
   */
  | { kind: "tools"; id: string; tools: readonly ChatTool[]; fold?: boolean | undefined }
  /**
   * The agent's task plan as a turn left it (decision 0117): "Completed 2 of 4 tasks" before a finished turn's answer;
   * "Tasks 1/4" at the end of the turn still `running`, with the task in progress as `current`. Desktop pins the running
   * turn's plan above the composer as the task board.
   */
  | {
      kind: "plan";
      id: string;
      label: string;
      current?: string | undefined;
      running?: boolean | undefined;
      tasks: readonly ChatPlanTask[];
    }
  /**
   * The files a finished turn edited, its subagents' included, after its last message (decisions 0117, 0150): the
   * changes card. `undo`: the turn is the conversation's latest, so the card offers Undo.
   */
  | {
      kind: "changes";
      id: string;
      files: readonly ChatChangedFile[];
      added: number;
      removed: number;
      undo?: boolean | undefined;
    }
  /** List of completed items reported by the agent (ticket id + title). */
  | {
      kind: "checklist";
      id: string;
      title: string;
      items: readonly { id: string; label: string }[];
    };

export type {
  ChatBackgroundTask,
  ChatChangedFile,
  ChatEntry,
  ChatPlanTask,
  ChatSpan,
  ChatSubagent,
  ChatSubagentStatus,
  ChatSubagentTool,
  ChatTool,
  ChatToolBlock,
  ChatToolKind,
  ChatToolLine,
  ChatToolOpen,
  ChatToolSpan,
  ChatToolStatus,
  ChatView,
};
