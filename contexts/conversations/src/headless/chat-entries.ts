import type { ConversationEntry } from "../contract.ts";
import { applyPlan, planRow } from "./chat-plan.ts";
import { subagentGroup, subagentNotice } from "./chat-subagents.ts";
import { clockTime, thinkingRow, toolRow, type ToolCall, type ToolResult } from "./chat-tools.ts";
import type { ChatChangedFile, ChatEntry, ChatPlanTask, ChatTool } from "./chat-view-types.ts";

type Notice = Extract<ConversationEntry, { kind: "notice" }>;

/**
 * Whether an entry ends the turn before it: the user's message or command, a notice that starts the agent on its own
 * (a background task finished) or marks the user stopping it, or a switch to another conversation.
 */
export function startsTurn(entry: ConversationEntry): boolean {
  return (
    entry.kind === "user" ||
    entry.kind === "command" ||
    (entry.kind === "notice" && !entry.midTurn) ||
    entry.kind === "new_conversation"
  );
}

/** A turn being mapped: its entries so far, the span of its records' timestamps, and the plan it changed. */
interface Turn {
  chat: ChatEntry[];
  start?: string | undefined;
  end?: string | undefined;
  /** The first plan change of the turn, which keys its plan row. */
  planId?: string | undefined;
  /** Files the turn's finished edit calls changed, its subagents' included, in the order first edited. */
  edits: Map<string, ChatChangedFile>;
  /** The turn's first edit call, which keys its changes row. */
  editId?: string | undefined;
}

/**
 * Maps conversation entries to the Chat view's presentation shape, keeping the source id as the key. Consecutive
 * tool calls and thinking share one block of rows; each call takes its result from wherever it arrived. Once a turn
 * has finished, everything before its answer folds into one "Worked for" entry (decision 0102); pass `live` while the
 * agent works or waits on a request, so the current turn keeps every step in view.
 */
/** Streamed chunks joined onto the message or thinking they continue, which keeps the first chunk's id. */
function joinContinued(entries: readonly ConversationEntry[]): ConversationEntry[] {
  const joined: ConversationEntry[] = [];
  for (const entry of entries) {
    const before = joined.at(-1);
    if ("continues" in entry && entry.continues && before?.kind === entry.kind) {
      joined[joined.length - 1] = { ...before, text: before.text + entry.text };
    } else joined.push(entry);
  }
  return joined;
}

export function toChatEntries(all: readonly ConversationEntry[], live = false): ChatEntry[] {
  // A subagent's own tool calls and results nest under the call that started it (decision 0089).
  const nested = new Map<string, ConversationEntry[]>();
  const joined = joinContinued(all);
  const entries = joined.filter((entry) => {
    const parent = "parent" in entry ? entry.parent : undefined;
    if (parent === undefined) return true;
    nested.set(parent, [...(nested.get(parent) ?? []), entry]);
    return false;
  });
  const results = new Map<string, ToolResult>();
  const agents = new Map<string, ToolCall>();
  const notices = new Map<string, Notice>();
  // Results come from subagents' entries too, so their edits count among the turn's changes.
  for (const entry of joined) if (entry.kind === "tool_result") results.set(entry.toolUseId, entry);
  for (const entry of entries) {
    if (entry.kind === "tool_call" && entry.tool === "agent") agents.set(entry.toolUseId, entry);
    else if (entry.kind === "notice" && entry.toolUseId) notices.set(entry.toolUseId, entry);
  }
  // A call with no result is still running, unless a later turn has started: then its turn ended without it.
  const lastUser = entries.findLastIndex(startsTurn);

  const chat: ChatEntry[] = [];
  // The plan carries across turns: a task made in one turn can finish in a later one.
  const plan = new Map<string, ChatPlanTask>();
  let turn: Turn = { chat: [], edits: new Map() };
  let tools: ChatTool[] | undefined;
  const endTurn = (finished: boolean) => {
    const row = turn.planId === undefined ? undefined : planRow(turn.planId, plan, finished);
    chat.push(...foldTurn(turn, finished, row));
    turn = { chat: [], edits: new Map() };
    tools = undefined;
  };
  /** Counts a finished edit call toward the turn's changes (decision 0117); a failed or running one changed nothing. */
  const noteEdit = (call: ConversationEntry) => {
    if (call.kind !== "tool_call" || call.tool !== "edit") return;
    const result = results.get(call.toolUseId);
    const key = call.file ?? call.text;
    if (result?.status !== "done" || key === "") return;
    const before = turn.edits.get(key);
    turn.editId ??= call.id;
    turn.edits.set(key, {
      path: call.text || key,
      added: (before?.added ?? 0) + (result.added ?? 0),
      removed: (before?.removed ?? 0) + (result.removed ?? 0),
      ...(call.file && { open: { file: call.file, diff: true } }),
    });
  };
  const stamp = (at: string | undefined) => {
    if (!at) return;
    turn.start ??= at;
    turn.end = at;
  };
  entries.forEach((entry, index) => {
    // A permission request shows as the request card while it waits; the tool row it asks about stays in the turn.
    if (entry.kind === "permission") return;
    // A plan change draws nothing where it happens, so tool calls around it stay in one block; the turn shows its plan
    // once, as the turn left it.
    if (entry.kind === "plan") {
      stamp(entry.at);
      applyPlan(plan, entry);
      turn.planId ??= `plan-${entry.id}`;
      return;
    }
    if (entry.kind === "tool_call" && entry.tool === "agent") {
      stamp(entry.at);
      for (const inner of nested.get(entry.toolUseId) ?? []) noteEdit(inner);
      tools = undefined;
      const agent = subagentGroup(entry, {
        result: results.get(entry.toolUseId),
        nested: nested.get(entry.toolUseId) ?? [],
        notice: notices.get(entry.toolUseId),
        turnEnded: index < lastUser,
      });
      turn.chat.push({ kind: "subagent", id: entry.id, agent });
      return;
    }
    if (entry.kind === "tool_call" || entry.kind === "tool_result" || entry.kind === "thinking") {
      stamp(entry.at);
      // Claude writes thinking blocks whose text is omitted; with nothing to open they get no row (decision 0101).
      if (entry.kind === "tool_result" || (entry.kind === "thinking" && entry.text.trim() === ""))
        return;
      noteEdit(entry);
      if (!tools) {
        tools = [];
        turn.chat.push({ kind: "tools", id: entry.id, tools });
      }
      tools.push(
        entry.kind === "tool_call"
          ? toolRow(entry, results.get(entry.toolUseId), index < lastUser)
          : thinkingRow(entry),
      );
      return;
    }
    // What a command printed follows it directly and joins its row; output whose command is not right before it (on
    // an earlier page) is left out.
    if (entry.kind === "command_output") {
      const command = chat.at(-1);
      const output = entry.text
        .split("\n")
        .find((line) => line.trim() !== "")
        ?.trim();
      if (turn.chat.length === 0 && command?.kind === "command" && !command.output && output)
        command.output = output;
      return;
    }
    // The next turn's work is timed from what started it.
    if (startsTurn(entry)) {
      endTurn(true);
      // Another conversation has a plan of its own.
      if (entry.kind === "new_conversation") plan.clear();
      chat.push(messageEntry(entry, agents));
      turn.start = entry.at;
      return;
    }
    // A compaction after the agent answered falls between turns, like a divider; one during the work is a step. Claude
    // compacts before a model call, so mid-work the turn's last entry is a step, never prose.
    if (entry.kind === "compaction" && turn.chat.at(-1)?.kind === "markdown") {
      endTurn(true);
      chat.push(messageEntry(entry, agents));
      return;
    }
    stamp(entry.at);
    tools = undefined;
    turn.chat.push(messageEntry(entry, agents));
  });
  endTurn(!live);
  return chat;
}

/** The files a finished turn changed, as one row after its last message (decision 0117). */
function changesRow({ edits, editId }: Turn): ChatEntry[] {
  if (editId === undefined || edits.size === 0) return [];
  const files = [...edits.values()];
  const sum = (count: "added" | "removed") => files.reduce((total, file) => total + file[count], 0);
  return [
    {
      kind: "changes",
      id: `changes-${editId}`,
      files,
      added: sum("added"),
      removed: sum("removed"),
    },
  ];
}

/**
 * A finished turn keeps its answer, the messages after its last step, and folds the steps before it (decision 0102).
 * A compaction during the turn is one of its steps; a turn whose only step is a compaction folds nothing. The plan
 * row sits between the folded steps and the answer, or after everything while the turn runs; the files it changed
 * follow its last message once it has finished (decision 0117).
 */
function foldTurn(turn: Turn, finished: boolean, plan: ChatEntry | undefined): ChatEntry[] {
  const { chat, start, end } = turn;
  const board = plan ? [plan] : [];
  if (!finished) return [...chat, ...board];
  const changes = changesRow(turn);
  const answerFrom = chat.findLastIndex((entry) => entry.kind !== "markdown") + 1;
  // The turn's entries were made here, so marking the answer in place touches nothing shared.
  const answer = chat.slice(answerFrom);
  for (const entry of answer) if (entry.kind === "markdown") entry.answer = true;
  const work = chat.slice(0, answerFrom);
  const first = work[0];
  if (!first || work.every((entry) => entry.kind === "compaction"))
    return [...work, ...board, ...answer, ...changes];
  return [
    { kind: "work", id: `work-${first.id}`, label: workedFor(start, end), entries: work },
    ...board,
    ...answer,
    ...changes,
  ];
}

/** "Worked for 4m 12s", from the user's message to the turn's last record; "Worked" when either time is missing. */
export function workedFor(start: string | undefined, end: string | undefined): string {
  const ms = start && end ? Date.parse(end) - Date.parse(start) : Number.NaN;
  if (!Number.isFinite(ms) || ms < 0) return "Worked";
  const seconds = Math.max(1, Math.round(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const parts = h > 0 ? [`${h}h`, `${m}m`] : m > 0 ? [`${m}m`, `${s}s`] : [`${s}s`];
  return `Worked for ${parts.join(" ")}`;
}

function messageEntry(
  entry: Exclude<
    ConversationEntry,
    {
      kind: "thinking" | "tool_call" | "tool_result" | "command_output" | "permission" | "plan";
    }
  >,
  agents: ReadonlyMap<string, ToolCall>,
): ChatEntry {
  switch (entry.kind) {
    case "command":
      return { kind: "command", id: entry.id, command: entry.text, time: clockTime(entry.at) };
    case "notice": {
      const agent = entry.toolUseId === undefined ? undefined : agents.get(entry.toolUseId);
      return {
        kind: "notice",
        id: entry.id,
        text: entry.text,
        ...(agent && subagentNotice(entry, agent)),
        tone: entry.tone,
        time: clockTime(entry.at),
      };
    }
    case "user":
      return { kind: "user", id: entry.id, text: entry.text, time: clockTime(entry.at) };
    case "assistant":
      return { kind: "markdown", id: entry.id, text: entry.text, time: clockTime(entry.at) };
    case "compaction":
      return { kind: "compaction", id: entry.id, text: entry.text, time: clockTime(entry.at) };
    case "new_conversation":
      return {
        kind: "separator",
        id: entry.id,
        label: "New conversation",
        time: clockTime(entry.at),
      };
  }
}
