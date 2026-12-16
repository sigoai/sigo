import type { ConversationEntry } from "../../contract/entry.ts";

// What every agent adapter shares (ADR-0012): an adapter only translates its agent's records into conversation
// entries, with these helpers, and leaves what shows to the shared Chat layer.

type ToolResultEntry = Extract<ConversationEntry, { kind: "tool_result" }>;
type NoticeEntry = Extract<ConversationEntry, { kind: "notice" }>;
type Hunk = NonNullable<ToolResultEntry["hunks"]>[number];

/** Lines of output, excerpt or diff Chat keeps per result; the row says how many there were. */
export const TOOL_OUTPUT_MAX_LINES = 200;
/** Characters of output Chat keeps per result, for outputs with very long lines. */
export const TOOL_OUTPUT_MAX_CHARS: number = 32 * 1024;
const INPUT_VALUE_MAX_CHARS = 500;
const INPUT_MAX_KEYS = 12;
/** Characters of a notice's detail (the contract's limit). */
const NOTICE_DETAIL_MAX_CHARS = 4096;

/** The turn the user stopped. Stop, not Interrupted: that word is for a terminal lost to a restart (GLOSSARY). */
export const STOPPED_NOTICE: {
  readonly kind: "notice";
  readonly text: "Stopped";
  readonly tone: "stopped";
} = {
  kind: "notice",
  text: "Stopped",
  tone: "stopped",
};

/**
 * A request of the turn that failed, as an error row (decision 0150) rather than the agent's message. `detail` is the
 * failure's first line.
 */
export function errorNotice(
  id: string,
  { text = "API error", detail, at }: { text?: string; detail: string; at?: string | undefined },
): NoticeEntry {
  const line = firstLine(detail);
  return {
    id,
    kind: "notice",
    text,
    tone: "failed",
    ...(line && { detail: line }),
    midTurn: true,
    ...(at && { at }),
  };
}

/** The first non-empty line of `text`, trimmed and cut to a notice's detail. */
export function firstLine(text: string): string {
  const line = text.split("\n").find((part) => part.trim() !== "") ?? "";
  return line.trim().slice(0, NOTICE_DETAIL_MAX_CHARS);
}

/** A path as the user sees it in the terminal: relative to the folder the agent runs in when it is inside it. */
export function shownPath(path: string, cwd: string | undefined): string {
  return cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;
}

/** An MCP tool's name as Claude Code writes it (`mcp__<server>__<tool>`), which Chat labels by the tool part. */
export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`.slice(0, 256);
}

export function cut(text: string): { text: string; lineCount: number } {
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  return {
    text: lines.slice(0, TOOL_OUTPUT_MAX_LINES).join("\n").slice(0, TOOL_OUTPUT_MAX_CHARS),
    lineCount: lines.length,
  };
}

export function firstString(input: Record<string, unknown>): unknown {
  return Object.values(input).find((value) => typeof value === "string");
}

export function inputLines(input: Record<string, unknown>): { key: string; value: string }[] {
  return Object.entries(input)
    .slice(0, INPUT_MAX_KEYS)
    .map(([key, value]) => ({
      key: key.slice(0, 256),
      value: (typeof value === "string" ? value : (JSON.stringify(value) ?? "")).slice(
        0,
        INPUT_VALUE_MAX_CHARS,
      ),
    }));
}

/** Hunks cut to the lines Chat keeps, with `added` / `removed` counted over the whole change. */
export function keptHunks(
  all: readonly {
    readonly oldStart: number;
    readonly newStart: number;
    readonly lines: readonly string[];
  }[],
): Pick<ToolResultEntry, "hunks" | "added" | "removed"> {
  let added = 0;
  let removed = 0;
  let budget = TOOL_OUTPUT_MAX_LINES;
  const hunks: { oldStart: number; newStart: number; lines: string[] }[] = [];
  for (const hunk of all) {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) added += 1;
      else if (line.startsWith("-")) removed += 1;
    }
    if (budget > 0) {
      const lines = hunk.lines.slice(0, budget).map((line) => line.slice(0, TOOL_OUTPUT_MAX_CHARS));
      budget -= lines.length;
      hunks.push({ oldStart: hunk.oldStart, newStart: hunk.newStart, lines });
    }
  }
  return { hunks, added, removed };
}

const linesOf = (text: string): string[] =>
  text === "" ? [] : text.replace(/\n$/, "").split("\n");

/**
 * Hunks turning `oldText` into `newText`: the whole text as added lines for a new file, else one hunk from the first
 * changed line to the last with three lines of context.
 * shortcut: one hunk spans every change in between; use a line diff if edits with far-apart changes read poorly.
 */
export function textChangeHunks(oldText: string | null | undefined, newText: string): Hunk[] {
  const before = linesOf(oldText ?? "");
  const after = linesOf(newText);
  if (!oldText)
    return after.length > 0
      ? [{ oldStart: 0, newStart: 1, lines: after.map((line) => `+${line}`) }]
      : [];
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start])
    start += 1;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end += 1;
  if (start === before.length && start === after.length) return [];
  const from = Math.max(0, start - 3);
  const lines = [
    ...before.slice(from, start).map((line) => ` ${line}`),
    ...before.slice(start, before.length - end).map((line) => `-${line}`),
    ...after.slice(start, after.length - end).map((line) => `+${line}`),
    ...before.slice(before.length - end, before.length - end + 3).map((line) => ` ${line}`),
  ];
  return [{ oldStart: from + 1, newStart: from + 1, lines }];
}

/** Whether `version` (`major.minor.patch`, anything after ignored) is at least `from` and below `below`. */
export function versionWithin(
  version: string,
  { from, below }: { readonly from: readonly number[]; readonly below: readonly number[] },
): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return false;
  const parts = match.slice(1, 4).map(Number);
  const compare = (bound: readonly number[]) => {
    for (const [index, part] of parts.entries()) {
      const limit = bound[index] ?? 0;
      if (part !== limit) return part - limit;
    }
    return 0;
  };
  return compare(from) >= 0 && compare(below) < 0;
}
