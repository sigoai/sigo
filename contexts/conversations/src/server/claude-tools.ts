import { z } from "zod";

import {
  ASK_MAX_QUESTIONS,
  type ConversationAsk,
  type ConversationEntry,
  type ConversationToolKind,
} from "../contract/entry.ts";
import { askQuestion } from "./ask-question.ts";

// Claude Code's tool calls and results, normalised into conversation entries (decision 0088). Names and result shapes
// follow what Claude Code writes to its transcript; anything unrecognised still shows, as an `other` tool.

type ToolCallEntry = Extract<ConversationEntry, { kind: "tool_call" }>;
type ToolResultEntry = Extract<ConversationEntry, { kind: "tool_result" }>;

/** Lines of output, excerpt or diff Chat keeps per result; the row says how many there were. */
export const TOOL_OUTPUT_MAX_LINES = 200;
/** Characters of output Chat keeps per result, for outputs with very long lines. */
export const TOOL_OUTPUT_MAX_CHARS: number = 32 * 1024;
const INPUT_VALUE_MAX_CHARS = 500;
const INPUT_MAX_KEYS = 12;

const TOOL_KINDS: Readonly<Record<string, ConversationToolKind>> = {
  Bash: "command",
  Read: "file",
  NotebookRead: "file",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Grep: "search",
  Glob: "search",
  WebSearch: "search",
  Agent: "agent",
  // What Claude Code called Agent before 2.1.
  Task: "agent",
};

/** The input key that holds what each known tool acts on. */
const SUBJECT_KEYS: Readonly<Record<string, string>> = {
  Bash: "command",
  Read: "file_path",
  NotebookRead: "notebook_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
  Grep: "pattern",
  Glob: "pattern",
  WebSearch: "query",
  Agent: "description",
  Task: "description",
  // A watcher Claude Code runs in the background; its script is in `command`.
  Monitor: "description",
};

/** Claude Code's question tool input (`AskUserQuestion`): one or more questions, each with labelled options. */
const askInputSchema = z.looseObject({
  questions: z
    .array(
      z.looseObject({
        question: z.string(),
        header: z.string().optional(),
        options: z.array(z.looseObject({ label: z.string(), description: z.string().optional() })),
        multiSelect: z.boolean().optional(),
      }),
    )
    .min(1),
});

/**
 * Claude Code's question tool as the request card asks it. One single choice is answered by its number. Several
 * questions, or a multiple choice, are each answered in turn (decision 0141; checked live against 2.1.347): a digit
 * picks a single choice and moves to the next question, or ticks a multiple choice's box, which Tab leaves. After the
 * last of several questions comes a review, where `1` submits; a multiple choice asked alone has a `Submit` row instead,
 * which Tab reaches and Enter presses.
 */
function askOf(input: Record<string, unknown>): ConversationAsk | undefined {
  const parsed = askInputSchema.safeParse(input);
  const all = parsed.success ? parsed.data.questions.slice(0, ASK_MAX_QUESTIONS) : [];
  const shown = all.map(askQuestion);
  const [first] = shown;
  if (!first) return undefined;
  const { multiple: _multiple, ...head } = first;
  if (shown.length === 1 && !first.multiple) return head;
  return {
    ...head,
    several: true,
    questions: shown,
    next: ["tab"],
    submit: shown.length === 1 ? ["enter"] : ["1"],
  };
}

export function toolCallEntry(
  id: string,
  block: { readonly id: string; readonly name: string; readonly input: Record<string, unknown> },
  { at, cwd }: { at: string | undefined; cwd: string | undefined },
): ToolCallEntry {
  const tool = TOOL_KINDS[block.name] ?? "other";
  const subjectKey = SUBJECT_KEYS[block.name];
  const subject = subjectKey ? block.input[subjectKey] : firstString(block.input);
  const scope = tool === "search" ? block.input.path : undefined;
  // Paths read relative to the project the agent runs in, as the user sees them in the terminal.
  const path = (value: string) =>
    cwd && value.startsWith(`${cwd}/`) ? value.slice(cwd.length + 1) : value;
  const relative = tool === "file" || tool === "edit" || block.name === "Glob";
  const agentType = tool === "agent" ? block.input.subagent_type : undefined;
  const ask = block.name === "AskUserQuestion" ? askOf(block.input) : undefined;
  return {
    id,
    kind: "tool_call",
    toolUseId: block.id,
    tool,
    name: block.name.slice(0, 256),
    text:
      typeof subject === "string"
        ? (relative ? path(subject) : subject).slice(0, TOOL_OUTPUT_MAX_CHARS)
        : "",
    ...(typeof scope === "string" && { scope: path(scope).slice(0, 4096) }),
    ...((tool === "file" || tool === "edit") &&
      typeof subject === "string" &&
      subject.startsWith("/") &&
      subject.length <= 4096 && { file: subject }),
    ...(tool === "other" && { input: inputLines(block.input) }),
    ...(tool === "command" &&
      typeof block.input.description === "string" &&
      block.input.description !== "" && { description: block.input.description.slice(0, 256) }),
    ...(typeof agentType === "string" && { agentType: agentType.slice(0, 256) }),
    ...(ask && { ask }),
    ...(at && { at }),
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

const readResultSchema = z.looseObject({
  file: z.looseObject({
    content: z.string(),
    startLine: z.number().int().min(1),
    totalLines: z.number().int().min(0),
  }),
});
const editResultSchema = z.looseObject({
  structuredPatch: z.array(
    z.looseObject({
      oldStart: z.number().int().min(0),
      newStart: z.number().int().min(0),
      lines: z.array(z.string()),
    }),
  ),
  type: z.string().optional(),
  content: z.string().optional(),
});
const interruptedResultSchema = z.looseObject({ interrupted: z.literal(true) });
/** A command or monitor Claude Code runs in the background: its result only says it started (decision 0121). */
const backgroundCommandSchema = z.looseObject({ backgroundTaskId: z.string().min(1).max(256) });
// A monitor; task tools' results also carry a `taskId`, but no timeout.
const monitorResultSchema = z.looseObject({
  taskId: z.string().min(1).max(256),
  timeoutMs: z.number(),
});
/** An Agent call's result: the subagent finished (`completed`), or went to the background and finishes later. */
const agentResultSchema = z.looseObject({
  agentId: z.string(),
  status: z.string(),
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).optional(),
  totalToolUseCount: z.number().int().nonnegative().optional(),
  totalDurationMs: z.number().int().nonnegative().optional(),
});

// Claude writes these in place of a result when the user stops or declines a tool call.
const INTERRUPTED_PREFIXES = [
  "[Request interrupted by user",
  "The user doesn't want to proceed with this tool use",
];

export function toolResultEntry(
  id: string,
  block: { readonly toolUseId: string; readonly content: string; readonly isError: boolean },
  toolUseResult: unknown,
  at: string | undefined,
): ToolResultEntry {
  const interrupted =
    interruptedResultSchema.safeParse(toolUseResult).success ||
    INTERRUPTED_PREFIXES.some((prefix) => block.content.startsWith(prefix));
  const status: ToolResultEntry["status"] = interrupted
    ? "interrupted"
    : block.isError
      ? "failed"
      : "done";
  const base = { id, kind: "tool_result" as const, toolUseId: block.toolUseId, status };
  const stamp = at ? { at } : {};

  const read = readResultSchema.safeParse(toolUseResult);
  if (read.success && !block.isError) {
    const { content, startLine, totalLines } = read.data.file;
    return { ...base, ...cut(content), firstLine: startLine, totalLines, ...stamp };
  }
  const edit = editResultSchema.safeParse(toolUseResult);
  if (edit.success && !block.isError) {
    return { ...base, text: "", lineCount: 0, ...editChange(edit.data), ...stamp };
  }
  const agent = agentResultSchema.safeParse(toolUseResult);
  if (agent.success && !block.isError && agent.data.status === "async_launched") {
    const taskId = agent.data.agentId.slice(0, 256);
    return { ...base, text: "", lineCount: 0, background: true, taskId, ...stamp };
  }
  const command = backgroundCommandSchema.safeParse(toolUseResult);
  const monitor = monitorResultSchema.safeParse(toolUseResult);
  const taskId = command.success
    ? command.data.backgroundTaskId
    : monitor.success
      ? monitor.data.taskId
      : undefined;
  if (taskId !== undefined && !block.isError && !interrupted) {
    return { ...base, text: "", lineCount: 0, background: true, taskId, ...stamp };
  }
  if (agent.success && !block.isError && agent.data.status === "completed") {
    // The structured result holds the report as the subagent wrote it; the block text may be wrapped for the agent.
    const { content, totalToolUseCount, totalDurationMs } = agent.data;
    const report = (content ?? []).flatMap((part) =>
      part.type === "text" && part.text ? [part.text] : [],
    );
    return {
      ...base,
      ...cut(report.length > 0 ? report.join("\n\n") : block.content),
      ...(totalToolUseCount !== undefined && { toolCount: totalToolUseCount }),
      ...(totalDurationMs !== undefined && { durationMs: totalDurationMs }),
      ...stamp,
    };
  }
  // Failed commands start with the exit code; validation errors come wrapped in a tag.
  const exit = /^Exit code (\d+)\n?/.exec(block.content);
  const text = (exit ? block.content.slice(exit[0].length) : block.content)
    .replace(/^<tool_use_error>/, "")
    .replace(/<\/tool_use_error>$/, "");
  return { ...base, ...cut(text), ...(exit && { exitCode: Number(exit[1]) }), ...stamp };
}

export function cut(text: string): { text: string; lineCount: number } {
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  return {
    text: lines.slice(0, TOOL_OUTPUT_MAX_LINES).join("\n").slice(0, TOOL_OUTPUT_MAX_CHARS),
    lineCount: lines.length,
  };
}

/** Hunks of an edit (a new file is one hunk of added lines), cut to the kept lines, with counts of the whole change. */
function editChange(
  result: z.infer<typeof editResultSchema>,
): Pick<ToolResultEntry, "hunks" | "added" | "removed"> {
  const all =
    result.structuredPatch.length === 0 && result.type === "create" && result.content
      ? [
          {
            oldStart: 0,
            newStart: 1,
            lines: cut(result.content)
              .text.split("\n")
              .map((line) => `+${line}`),
          },
        ]
      : result.structuredPatch;
  return keptHunks(all);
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
