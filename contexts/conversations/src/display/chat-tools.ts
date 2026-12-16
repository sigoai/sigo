import type { ConversationEntry } from "../contract.ts";
import { callVerb, thoughtFor } from "./chat-verbs.ts";
import type { ChatTool, ChatToolLine, ChatToolSpan } from "./chat-view-types.ts";

// Tool rows for the Chat view (decision 0088): what each kind says on its row, in its body and in its footer.
// A call reads in the past tense once it settles and in the -ing form while it runs; a failed call names its outcome
// apart, so clients draw only that in danger (decision 0151).

export type ToolCall = Extract<ConversationEntry, { kind: "tool_call" }>;
export type ToolResult = Extract<ConversationEntry, { kind: "tool_result" }>;
type Status = NonNullable<ChatTool["status"]>;
type Block = NonNullable<ChatTool["block"]>;

export function thinkingRow(
  entry: Extract<ConversationEntry, { kind: "thinking" }>,
  /** When the next record came: transcripts do not say how long the agent thought, so this bounds it. */
  endAt: string | undefined,
): ChatTool {
  const thoughts = entry.text.split(/\n\s*\n/).filter((thought) => thought.trim() !== "");
  const took = thoughtFor(spanMs(entry.at, endAt));
  return {
    id: entry.id,
    kind: "thinking",
    label: took ? `Thought for ${took}` : "Thinking",
    thoughts,
  };
}

/** Where a task the agent started in the background stands (decision 0121): running, or how it ended. */
export type BackgroundEnd =
  | { readonly tone: "running" }
  | {
      readonly tone: "done" | "failed" | "stopped";
      readonly text: string;
      /** When the notice that ended it came, and how long it says the task ran. */
      readonly at?: string | undefined;
      readonly durationMs?: number | undefined;
    };

const BACKGROUND_STATUS = {
  running: "running",
  done: "done",
  failed: "failed",
  stopped: "interrupted",
} as const satisfies Record<BackgroundEnd["tone"], Status>;

export function toolRow(
  call: ToolCall,
  result: ToolResult | undefined,
  turnEnded: boolean,
  /** Set for a call that went to the background: its result only said it started. */
  background?: BackgroundEnd,
): ChatTool {
  const status: Status = background
    ? BACKGROUND_STATUS[background.tone]
    : (result?.status ?? (turnEnded ? "interrupted" : "running"));
  const row = { id: call.id, status };
  const parts = rowParts(call, result, status);
  if (!background) return { ...row, ...parts };
  // A background task runs on after its call returned, until its notice (or a stop) ends it.
  const state =
    background.tone === "running"
      ? "Running in the background"
      : background.tone === "done"
        ? "Finished in the background"
        : background.tone === "failed"
          ? background.text
          : "Stopped";
  const failed = background.tone === "failed";
  return {
    ...row,
    ...parts,
    background: true,
    backgroundTask: backgroundTask(call, background),
    summary:
      call.tool === "command"
        ? failed
          ? undefined
          : state
        : dotted(call.text, failed ? "" : state) || undefined,
    outcome: failed ? state : undefined,
    ...(parts.block && { block: { ...parts.block, lead: state, rest: undefined } }),
  };
}

/** A background command's or monitor's line in the background strip (decision 0136). */
function backgroundTask(
  call: ToolCall,
  end: BackgroundEnd,
): NonNullable<ChatTool["backgroundTask"]> {
  const command = call.tool === "command";
  // A monitor is named by its description (decision 0121) and runs its `script`.
  const script = command ? call.text : (call.script ?? "");
  const description = command ? call.description : call.text;
  const ms = end.tone === "running" ? undefined : (end.durationMs ?? spanMs(call.at, end.at));
  return {
    ...(description && { description }),
    latest: end.tone === "failed" ? end.text : (script.split("\n")[0] ?? ""),
    ...(ms !== undefined && { durationMs: ms }),
  };
}

/** Milliseconds from one record's timestamp to another's; undefined when either is missing or they run backwards. */
export function spanMs(from: string | undefined, to: string | undefined): number | undefined {
  const ms = from && to ? Date.parse(to) - Date.parse(from) : Number.NaN;
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

function rowParts(call: ToolCall, result: ToolResult | undefined, status: Status): RowParts {
  switch (call.tool) {
    case "command":
      return commandRow(call, result, status);
    case "file":
      return fileRow(call, result, status);
    case "edit":
      return editRow(call, result, status);
    case "search":
      return searchRow(call, result, status);
    // Subagents get their own group (chat-subagents.ts); one nested deeper still reads as a tool.
    case "agent":
    case "other":
      return otherRow(call, result, status);
  }
}

type RowParts = Omit<ChatTool, "id" | "status">;

function commandRow(call: ToolCall, result: ToolResult | undefined, status: Status): RowParts {
  const output = linesOf(result?.text);
  const prompt = call.text.split("\n").map((text, index): ChatToolLine => ({
    parts: [{ text: index === 0 ? "$ " : "  ", tone: "comment" }, { text }],
  }));
  const placeholder =
    status === "running"
      ? "No output yet"
      : status === "interrupted"
        ? "Stopped before it finished"
        : undefined;
  const body =
    output.length > 0
      ? withCutNote(
          output.map((text) => plain(text)),
          result,
        )
      : placeholder
        ? [{ parts: [{ text: placeholder, tone: "comment" as const }] }]
        : [];
  const last = output.findLast((line) => line.trim() !== "")?.trim();
  const exit = result?.exitCode !== undefined ? `Exit ${result.exitCode}` : undefined;
  // Running says itself in the verb; a failure names its exit code apart, then the last line it printed.
  const summary = {
    running: undefined,
    done: last ?? "No output",
    failed: last,
    interrupted: "Interrupted",
  }[status];
  const lead = {
    running: "Running",
    done: exit ?? "Exit 0",
    failed: exit ?? "Failed",
    interrupted: "Interrupted",
  }[status];
  return {
    kind: "command",
    label: callVerb(call, status) ?? "",
    command: call.text.split("\n")[0] ?? "",
    summary,
    ...(status === "failed" && { outcome: exit ?? "Failed" }),
    block: {
      label: "Command output",
      lines: [...prompt, ...body],
      total: prompt.length + (result?.lineCount ?? 0),
      lead,
      rest: since(call, result),
    },
  };
}

function fileRow(call: ToolCall, result: ToolResult | undefined, status: Status): RowParts {
  const path = call.text;
  const lines = linesOf(result?.text);
  const label = callVerb(call, status) ?? "";
  if (status !== "done" || !result)
    return { kind: "file", label, ...unfinished(path, result, status) };
  const first = result.firstLine ?? 1;
  const total = result.totalLines ?? result.lineCount;
  const last = first + Math.max(lines.length, 1) - 1;
  return {
    kind: "file",
    label,
    summary: dotted(path, plural(total, "line")),
    block: {
      label: "File excerpt",
      lines: lines.map((text, index) => ({ num: String(first + index), parts: [{ text }] })),
      total: lines.length,
      path,
      rest: lines.length === 0 ? "Empty file" : `Lines ${first}–${last} of ${total}`,
      ...(call.file && { open: { file: call.file, line: first } }),
    },
  };
}

function editRow(call: ToolCall, result: ToolResult | undefined, status: Status): RowParts {
  const label = callVerb(call, status) ?? "";
  const path = call.text;
  if (status !== "done" || !result?.hunks)
    return { kind: "edit", label, ...unfinished(path, result, status) };
  const lines = result.hunks.flatMap(hunkLines);
  return {
    kind: "edit",
    label,
    summary: path,
    counts: { added: result.added ?? 0, removed: result.removed ?? 0 },
    ...(lines.length > 0 && {
      block: {
        label: "Changes",
        lines,
        rest: plural(result.hunks.length, "hunk"),
        ...(call.file && {
          open: { file: call.file, line: result.hunks[0]?.newStart, diff: true },
        }),
      },
    }),
  };
}

/** A hunk as diff rows: its header, then each line numbered on the side it belongs to. */
function hunkLines(hunk: NonNullable<ToolResult["hunks"]>[number]): ChatToolLine[] {
  const removed = hunk.lines.filter((line) => !line.startsWith("+")).length;
  const added = hunk.lines.filter((line) => !line.startsWith("-")).length;
  const header = `@@ -${hunk.oldStart},${removed} +${hunk.newStart},${added} @@`;
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  const rows = hunk.lines.map((line): ChatToolLine => {
    const sign = line.startsWith("+") ? "+" : line.startsWith("-") ? "-" : " ";
    const num = sign === "-" ? oldLine : newLine;
    if (sign !== "+") oldLine += 1;
    if (sign !== "-") newLine += 1;
    return { num: String(num), sign, parts: [{ text: line.slice(1) }] };
  });
  return [{ num: "", sign: " ", hunk: true, parts: [{ text: header, tone: "comment" }] }, ...rows];
}

function searchRow(call: ToolCall, result: ToolResult | undefined, status: Status): RowParts {
  const subject = call.scope ? `"${call.text}" in ${call.scope}` : `"${call.text}"`;
  const label = callVerb(call, status) ?? "";
  if (status !== "done" || !result)
    return { kind: "search", label, ...unfinished(subject, result, status) };
  const output = linesOf(result.text);
  const groups = groupMatches(output);
  if (!groups) {
    return {
      kind: "search",
      label,
      summary: dotted(subject, plural(result.lineCount, "result")),
      block: {
        label: "Search results",
        lines: withCutNote(
          output.map((text) => plain(text)),
          result,
        ),
        total: result.lineCount,
        rest: plural(result.lineCount, "result"),
      },
    };
  }
  const matches = groups.reduce((sum, group) => sum + group.hits.length, 0);
  const facts = `${plural(matches, "match", "matches")} in ${plural(groups.length, "file")}`;
  const pattern = matcher(call.text);
  const lines: ChatToolLine[] = [];
  for (const { file, hits } of groups) {
    lines.push(caption(`${file} · ${hits.length}`));
    for (const { num, text } of hits) lines.push({ num, parts: underline(text, pattern) });
  }
  return {
    kind: "search",
    label,
    summary: dotted(subject, facts),
    block: { label: "Search results", lines, rest: facts, showAllLabel: "Show all" },
  };
}

/** `path:line:text` output grouped by file; undefined when the output is not in that shape. */
function groupMatches(
  lines: readonly string[],
): { file: string; hits: { num: string; text: string }[] }[] | undefined {
  const groups: { file: string; hits: { num: string; text: string }[] }[] = [];
  for (const line of lines) {
    const match = /^(.+?):(\d+):(.*)$/.exec(line);
    if (!match) return undefined;
    const [, file = "", num = "", text = ""] = match;
    const group = groups.at(-1);
    if (group?.file === file) group.hits.push({ num, text });
    else groups.push({ file, hits: [{ num, text }] });
  }
  return groups.length > 0 ? groups : undefined;
}

/** The search pattern as a JavaScript expression when it reads as one, else as literal text. */
function matcher(pattern: string): RegExp | string {
  try {
    return new RegExp(pattern);
  } catch {
    return pattern;
  }
}

function underline(text: string, pattern: RegExp | string): ChatToolSpan[] {
  const found =
    typeof pattern === "string"
      ? { index: text.indexOf(pattern), length: pattern.length }
      : ((match) =>
          match ? { index: match.index, length: match[0].length } : { index: -1, length: 0 })(
          pattern.exec(text),
        );
  if (found.index < 0 || found.length === 0) return [{ text }];
  const end = found.index + found.length;
  return [
    { text: text.slice(0, found.index) },
    { text: text.slice(found.index, end), tone: "match" },
    { text: text.slice(end) },
  ];
}

function otherRow(call: ToolCall, result: ToolResult | undefined, status: Status): RowParts {
  // MCP tools are named `mcp__<server>__<tool>`; the tool part says what it does.
  const label = call.name.split("__").at(-1) || call.name;
  const input = (call.input ?? []).map(({ key, value }): ChatToolLine => ({
    parts: [
      { text: key, tone: "key" },
      { text: ": ", tone: "operator" },
      { text: JSON.stringify(value), tone: "string" },
    ],
  }));
  const output = linesOf(result?.text);
  const lines = [
    ...(input.length > 0 ? [caption("Input"), ...input] : []),
    ...(output.length > 0
      ? [
          caption("Output"),
          ...withCutNote(
            output.map((text) => plain(text)),
            result,
          ),
        ]
      : []),
  ];
  const ending = status === "done" ? undefined : unfinished(call.text, result, status);
  return {
    kind: "other",
    label,
    summary: ending ? ending.summary : call.text,
    ...(ending?.outcome && { outcome: ending.outcome }),
    ...(lines.length > 0 && {
      block: {
        label: "Tool input and output",
        lines,
        ...(ending?.block ?? { rest: duration(call.at, result?.at) }),
      },
    }),
  };
}

/** Row ending and footer for a file, edit or search that did not finish (decision 0088). */
function unfinished(
  subject: string,
  result: ToolResult | undefined,
  status: Status,
): { summary: string | undefined; outcome?: string; block?: Block } {
  if (status === "running") return { summary: subject };
  if (status === "interrupted") {
    return {
      summary: dotted(subject, "Interrupted"),
      block: { label: "Tool output", lines: [], lead: "Interrupted" },
    };
  }
  const reason =
    linesOf(result?.text)
      .find((line) => line.trim() !== "")
      ?.trim() ?? "Failed";
  return {
    summary: subject || undefined,
    outcome: reason,
    block: {
      label: "Tool output",
      lines: linesOf(result?.text).map((text) => plain(text)),
      lead: "Failed",
      rest: ` · ${reason}`,
    },
  };
}

/** A sans heading line inside a code surface, such as a file name or `Input`. */
function caption(text: string): ChatToolLine {
  return { parts: [{ text, tone: "caption" }] };
}

function linesOf(text: string | undefined): string[] {
  return text ? text.split("\n") : [];
}

function plain(text: string): ChatToolLine {
  return { parts: [{ text }] };
}

/** Says how many lines Chat did not keep, at the end of a body cut on the computer. */
function withCutNote(lines: ChatToolLine[], result: ToolResult | undefined): ChatToolLine[] {
  const missing = (result?.lineCount ?? 0) - lines.length;
  if (missing <= 0) return lines;
  return [
    ...lines,
    { parts: [{ text: `… ${plural(missing, "more line")} in the terminal`, tone: "comment" }] },
  ];
}

/** ` · 21 s` after a footer lead, or nothing when the time is unknown. */
function since(call: ToolCall, result: ToolResult | undefined): string {
  const took = duration(call.at, result?.at);
  return took ? ` · ${took}` : "";
}

/** How long a tool ran, from its call to its result: `1.2 s`, `21 s`, `3 min`. */
function duration(from: string | undefined, to: string | undefined): string | undefined {
  if (!from || !to) return undefined;
  const ms = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(ms) || ms < 100) return undefined;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** Parts joined with ` · `, skipping empty ones (a call can lack its subject). */
function dotted(...parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(" · ");
}

function plural(count: number, word: string, many = `${word}s`): string {
  return `${count} ${count === 1 ? word : many}`;
}

/** `HH:MM` in local time for a transcript timestamp; undefined when absent or unparseable. */
export function clockTime(at: string | undefined): string | undefined {
  const date = at ? new Date(at) : undefined;
  if (!date || Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}
