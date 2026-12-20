import type { OperationApprovalSliceVm } from "sigo-native";

import type {
  ChangedFileVm,
  ChatRowVm,
  ChatToolCallRowVm,
  OperationApprovalState,
  OperationApprovalVm,
  SlashCommandVm,
} from "./types.ts";

/**
 * Formats the display verb for a tool call matching `ChatToolRow.dc.html` (decision 0151):
 * past tense once settled (`Ran`, `Read`, `Edited`, `Searched`), `-ing` while running.
 */
export function formatToolVerb(
  toolKind: string | null | undefined,
  status: string,
  fallbackName?: string,
): string {
  const running = status === "running";
  switch (toolKind) {
    case "command":
      return running ? "Running" : "Ran";
    case "file":
      return running ? "Reading" : "Read";
    case "edit":
      return running ? "Editing" : "Edited";
    case "search":
      return running ? "Searching" : "Searched";
    case "thinking":
      return running ? "Thinking..." : "Thought";
    case "agent":
      return running ? "Running agent" : "Ran agent";
    default:
      return fallbackName && fallbackName.length > 0 ? fallbackName : running ? "Running" : "Ran";
  }
}

function plural(count: number, singular: string, pluralWord: string): string {
  return count === 1 ? `1 ${singular}` : `${count} ${pluralWord}`;
}

/**
 * Builds the canonical past-tense summary line for a collapsed tool group (`ChatToolGroup.dc.html`,
 * decision 0101 / 0150), e.g. `"Ran 2 commands, read 3 files, edited 2 files"`.
 */
export function summarizeToolGroup(
  tools: readonly ChatToolCallRowVm[],
  fallbackTitle: string,
): string {
  if (tools.length === 0) return fallbackTitle;
  let commands = 0;
  let files = 0;
  let edits = 0;
  let searches = 0;
  let agents = 0;
  let others = 0;

  for (const tool of tools) {
    if (tool.toolKind === "thinking") continue;
    switch (tool.toolKind) {
      case "command":
        commands += 1;
        break;
      case "file":
        files += 1;
        break;
      case "edit":
        edits += 1;
        break;
      case "search":
        searches += 1;
        break;
      case "agent":
        agents += 1;
        break;
      default:
        others += 1;
        break;
    }
  }

  const parts: string[] = [];
  if (commands > 0) parts.push(`ran ${plural(commands, "command", "commands")}`);
  if (files > 0) parts.push(`read ${plural(files, "file", "files")}`);
  if (edits > 0) parts.push(`edited ${plural(edits, "file", "files")}`);
  if (searches > 0) parts.push(`searched ${plural(searches, "pattern", "patterns")}`);
  if (agents > 0) parts.push(`ran ${plural(agents, "agent", "agents")}`);
  if (others > 0) parts.push(`used ${plural(others, "tool", "tools")}`);

  if (parts.length === 0) return fallbackTitle;
  const joined = parts.join(", ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

/** Formats duration in milliseconds as `"38s"` or `"1m 02s"`. */
export function formatDurationMs(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) return "";
  const totalSec = Math.round(durationMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}m ${String(sec).padStart(2, "0")}s`;
}

export interface DiffPreviewLine {
  readonly sign: "+" | "-" | " ";
  readonly text: string;
}

export interface DiffPreviewSlice {
  readonly lines: readonly DiffPreviewLine[];
  readonly remaining: number;
}

/**
 * Extracts the first `maxLines` changed/context lines from a unified diff patch for the closed
 * edit preview (`ChatToolRow.dc.html`, decision 0119), omitting file and hunk headers.
 */
export function sliceDiffPreview(patch: string, maxLines = 6): DiffPreviewSlice {
  const rawLines = patch.split("\n");
  const body: DiffPreviewLine[] = [];
  for (const line of rawLines) {
    if (
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("@@ ") ||
      line.startsWith("diff --git") ||
      line.startsWith("index ")
    ) {
      continue;
    }
    if (line.startsWith("+")) {
      body.push({ sign: "+", text: line.slice(1) });
    } else if (line.startsWith("-")) {
      body.push({ sign: "-", text: line.slice(1) });
    } else if (line.length > 0) {
      body.push({ sign: " ", text: line.startsWith(" ") ? line.slice(1) : line });
    }
  }
  if (body.length <= maxLines) {
    return { lines: body, remaining: 0 };
  }
  return {
    lines: body.slice(0, maxLines),
    remaining: body.length - maxLines,
  };
}

/** Aggregates edited files from transcript rows when explicit `changedFiles` are not provided. */
export function collectChangedFilesFromRows(rows: readonly ChatRowVm[]): ChangedFileVm[] {
  const byPath = new Map<string, ChangedFileVm>();
  const addFile = (path: string | null, added: number, removed: number, patch: string | null) => {
    if (!path || (added === 0 && removed === 0 && patch === null)) return;
    const slashIdx = path.lastIndexOf("/");
    const name = slashIdx >= 0 ? path.slice(slashIdx + 1) : path;
    const dir = slashIdx >= 0 ? path.slice(0, slashIdx) : "";
    const existing = byPath.get(path);
    if (existing) {
      byPath.set(path, {
        ...existing,
        added: existing.added + added,
        removed: existing.removed + removed,
        diffPatch: patch ?? existing.diffPatch ?? null,
      });
    } else {
      byPath.set(path, { name, dir, path, added, removed, diffPatch: patch });
    }
  };

  for (const row of rows) {
    if (row.kind === "tool" && (row.toolKind === "edit" || row.diffPatch !== null)) {
      addFile(row.file, row.diffAdded, row.diffRemoved, row.diffPatch);
    } else if (row.kind === "tool_group") {
      for (const tool of row.groupedTools) {
        if (tool.toolKind === "edit" || tool.diffPatch !== null) {
          addFile(tool.file, tool.diffAdded, tool.diffRemoved, tool.diffPatch);
        }
      }
    }
  }
  return Array.from(byPath.values());
}

export type CompletionKind = "mention" | "command" | "skill";

export interface CompletionTrigger {
  readonly kind: CompletionKind;
  readonly query: string;
  readonly startIndex: number;
}

export interface CompletionItem {
  readonly id: string;
  readonly kind: CompletionKind;
  readonly label: string;
  readonly secondary: string;
  readonly insertText: string;
  readonly terminal?: boolean;
}

/**
 * Detects an active `@` file mention, leading `/` slash command, or `$` skill trigger at the end
 * of the composer draft (`ChatComposer.dc.html`, decisions 0099 & 0119).
 */
export function detectCompletionTrigger(draft: string): CompletionTrigger | null {
  if (draft.length === 0) return null;
  if (draft.startsWith("/") && !/\s/.test(draft)) {
    return { kind: "command", query: draft.slice(1).toLowerCase(), startIndex: 0 };
  }
  const match = /(?:^|\s)([@$])([^\s]*)$/.exec(draft);
  if (!match) return null;
  const sigil = match[1];
  const rawQuery = match[2] ?? "";
  const startIndex = draft.length - rawQuery.length - 1;
  return {
    kind: sigil === "@" ? "mention" : "skill",
    query: rawQuery.toLowerCase(),
    startIndex,
  };
}

/** Filters completion items from existing command, skill, and file-candidate data sources. */
export function filterCompletions(
  trigger: CompletionTrigger | null,
  commands: readonly SlashCommandVm[],
  skills: readonly SlashCommandVm[],
  files: readonly string[],
): CompletionItem[] {
  if (!trigger) return [];
  const q = trigger.query;
  if (trigger.kind === "command") {
    return commands
      .filter((cmd) => {
        const clean = cmd.name.startsWith("/") ? cmd.name.slice(1) : cmd.name;
        return clean.toLowerCase().includes(q) || cmd.description.toLowerCase().includes(q);
      })
      .slice(0, 8)
      .map((cmd) => {
        const full = cmd.name.startsWith("/") ? cmd.name : `/${cmd.name}`;
        return {
          id: `cmd:${full}`,
          kind: "command" as const,
          label: cmd.hint ? `${full} ${cmd.hint}` : full,
          secondary: cmd.description,
          insertText: `${full} `,
          terminal: cmd.terminal,
        };
      });
  }
  if (trigger.kind === "skill") {
    return skills
      .filter((sk) => {
        const clean = sk.name.startsWith("$") ? sk.name.slice(1) : sk.name;
        return clean.toLowerCase().includes(q) || sk.description.toLowerCase().includes(q);
      })
      .slice(0, 8)
      .map((sk) => {
        const full = sk.name.startsWith("$") ? sk.name : `$${sk.name}`;
        return {
          id: `skill:${full}`,
          kind: "skill" as const,
          label: full,
          secondary: sk.description,
          insertText: `${full} `,
        };
      });
  }
  return files
    .filter((filePath) => filePath.toLowerCase().includes(q))
    .slice(0, 8)
    .map((filePath) => {
      const slashIdx = filePath.lastIndexOf("/");
      const name = slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath;
      const dir = slashIdx >= 0 ? filePath.slice(0, slashIdx) : "";
      return {
        id: `file:${filePath}`,
        kind: "mention" as const,
        label: name,
        secondary: dir,
        insertText: `@${filePath} `,
      };
    });
}

/** Replaces the active completion trigger token in `draft` with the selected item's text. */
export function applyCompletion(
  draft: string,
  trigger: CompletionTrigger,
  item: CompletionItem,
): string {
  return `${draft.slice(0, trigger.startIndex)}${item.insertText}`;
}

/** Maps a Rust `OperationApprovalSliceVm` into the Chat `RequestCard` approval view model. */
export function mapOperationApprovalSlice(slice: OperationApprovalSliceVm): OperationApprovalVm {
  const normalized = slice.state.toLowerCase();
  let state: OperationApprovalState = "pending";
  if (normalized === "approved") state = "approved";
  else if (normalized === "declined") state = "declined";
  else if (normalized === "expired") state = "expired";
  else if (normalized === "unavailable") state = "unavailable";

  return {
    id: slice.id,
    action: slice.action,
    agent: slice.agent || "Claude Code",
    fromComputer: slice.computerName || "This computer",
    targetComputer: slice.target || slice.computerName || "This computer",
    state,
    decidedBy: slice.decidedBy ?? null,
  };
}

/** Constructs a dimmed queued user message row (`ChatThread.dc.html`, decision 0117). */
export function buildQueuedRow(id: string, text: string): ChatRowVm {
  return {
    id: `queued:${id}`,
    kind: "message",
    role: "user",
    title: "You",
    what: "",
    text,
    output: "",
    file: null,
    diffPatch: null,
    diffAdded: 0,
    diffRemoved: 0,
    toolKind: null,
    status: "queued",
    streaming: false,
    exitCode: null,
    durationMs: null,
    failedCount: 0,
    groupedTools: [],
    planTasks: [],
    queued: true,
  };
}

/** Applies a fixture/optimistic config selection override without object spread inside `.map()`. */
export function overrideConfigOption(
  opt: import("./types.ts").AgentConfigOptionVm,
  nextVal: string,
): import("./types.ts").AgentConfigOptionVm {
  const match = opt.choices.find((c) => c.value === nextVal);
  return {
    id: opt.id,
    name: opt.name,
    category: opt.category,
    value: nextVal,
    label: match?.name ?? nextVal,
    note: opt.note,
    more: opt.more,
    choices: opt.choices,
  };
}
