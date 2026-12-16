import type { ConversationEntry } from "../contract.ts";
import { changesCard } from "./chat-changes.ts";
import { applyPlan, planRow } from "./chat-plan.ts";
import { subagentGroup, subagentNotice } from "./chat-subagents.ts";
import {
  clockTime,
  thinkingRow,
  toolRow,
  type BackgroundEnd,
  type ToolCall,
  type ToolResult,
} from "./chat-tools.ts";
import type {
  ChatChangedFile,
  ChatEntry,
  ChatPlanTask,
  ChatTool,
  ChatView,
} from "./chat-view-types.ts";

type Notice = Extract<ConversationEntry, { kind: "notice" }>;
/** A notice that says how a task the agent started ended; hooks and blocked messages are not finishes. */
type Finish = Notice & { tone: "done" | "failed" | "stopped" };
const isFinish = (notice: Notice): notice is Finish =>
  notice.tone === "done" || notice.tone === "failed" || notice.tone === "stopped";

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

interface ChatEntriesOptions {
  /** The agent works or waits on a request, so the current turn has not finished. */
  readonly live?: boolean | undefined;
  /** Normal folds each run into one line and leaves thinking out; Detailed shows every call and thought open. */
  readonly view?: ChatView | undefined;
}

/**
 * Maps conversation entries to the Chat view's presentation shape, keeping the source id as the key; it is the one
 * place that decides what the stream shows, for every agent and client (decision 0150). The agent's text stays where
 * it was written, and the calls between two of its messages are one run in their place; each call takes its result
 * from wherever it arrived. A finished turn ends with the files it changed.
 */
export function toChatEntries(
  all: readonly ConversationEntry[],
  { live = false, view = "normal" }: ChatEntriesOptions = {},
): ChatEntry[] {
  const detailed = view === "detailed";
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
  const notices = new Map<string, Finish>();
  // Results come from subagents' entries too, so their edits count among the turn's changes.
  for (const entry of joined) if (entry.kind === "tool_result") results.set(entry.toolUseId, entry);
  // Background tasks the agent stopped itself (`TaskStop`): they end without a notice.
  const stopped = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "tool_call" && entry.tool === "agent") agents.set(entry.toolUseId, entry);
    else if (entry.kind === "notice" && entry.toolUseId && isFinish(entry))
      notices.set(entry.toolUseId, entry);
    else if (entry.kind === "tool_call" && entry.stops) stopped.add(entry.stops);
  }
  // A call with no result is still running, unless a later turn has started: then its turn ended without it.
  const lastUser = entries.findLastIndex(startsTurn);

  const chat: ChatEntry[] = [];
  // The plan carries across turns: a task made in one turn can finish in a later one.
  const plan = new Map<string, ChatPlanTask>();
  let turn: Turn = { chat: [], edits: new Map() };
  let tools: ChatTool[] | undefined;
  // The changes card of the turn ended last: the conversation's latest turn offers Undo (decision 0150).
  let lastCard: ChatEntry | undefined;
  const endTurn = (finished: boolean) => {
    const row = turn.planId === undefined ? undefined : planRow(turn.planId, plan, finished);
    const ended = finishTurn(turn, finished, row);
    lastCard = ended.find((entry) => entry.kind === "changes");
    chat.push(...ended);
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
        stopped: stoppedTask(results.get(entry.toolUseId), stopped),
      });
      turn.chat.push({ kind: "subagent", id: entry.id, agent });
      return;
    }
    if (entry.kind === "tool_call" || entry.kind === "tool_result" || entry.kind === "thinking") {
      stamp(entry.at);
      // Normal leaves thinking out (decision 0150); Claude writes thinking blocks whose text is omitted, which have
      // nothing to open in Detailed either (decision 0101).
      if (
        entry.kind === "tool_result" ||
        (entry.kind === "thinking" && (!detailed || entry.text.trim() === ""))
      )
        return;
      noteEdit(entry);
      if (!tools) {
        tools = [];
        turn.chat.push({ kind: "tools", id: entry.id, tools });
      }
      const row =
        entry.kind === "tool_call"
          ? toolRow(
              entry,
              results.get(entry.toolUseId),
              index < lastUser,
              backgroundEnd(results.get(entry.toolUseId), notices.get(entry.toolUseId), stopped),
            )
          : thinkingRow(entry, entries[index + 1]?.at);
      tools.push(detailed ? { ...row, defaultExpanded: true } : row);
      return;
    }
    // What a command printed follows it directly and joins its row, in full (decision 0150); output whose command is
    // not right before it (on an earlier page) is left out.
    if (entry.kind === "command_output") {
      const command = chat.at(-1);
      const output = entry.text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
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
    const shown = messageEntry(entry, agents);
    const before = turn.chat.at(-1);
    // A retried error takes the row of the attempt before it, so a turn shows only the latest (decision 0150).
    if (shown.kind === "notice" && shown.tone === "failed" && isSameFailure(before, shown))
      turn.chat[turn.chat.length - 1] = shown;
    else turn.chat.push(shown);
  });
  endTurn(!live);
  if (lastCard?.kind === "changes") lastCard.undo = true;
  // Normal shows a run of two or more calls as one line (decision 0101); Detailed shows each call. The entries were
  // made here, so setting the flag in place touches nothing shared.
  for (const entry of chat)
    if (entry.kind === "tools") entry.fold = !detailed && entry.tools.length > 1;
  return chat;
}

/** Whether `before` is a failure row with the same text, which a retry of it replaces. */
function isSameFailure(before: ChatEntry | undefined, failure: ChatEntry & { kind: "notice" }) {
  return before?.kind === "notice" && before.tone === "failed" && before.text === failure.text;
}

/** Whether the agent stopped the background task a call started: a later call `stops` its task id. */
function stoppedTask(result: ToolResult | undefined, stopped: ReadonlySet<string>): boolean {
  return result?.taskId !== undefined && stopped.has(result.taskId);
}

/**
 * How a task the agent started in the background ended (decision 0121): its finish notice, or `stopped` when the
 * agent stopped it itself; undefined while it runs, or for a call that did not go to the background.
 */
function backgroundEnd(
  result: ToolResult | undefined,
  notice: Finish | undefined,
  stopped: ReadonlySet<string>,
): BackgroundEnd | undefined {
  if (!result?.background) return undefined;
  if (notice)
    return { tone: notice.tone, text: notice.text, at: notice.at, durationMs: notice.durationMs };
  return stoppedTask(result, stopped) ? { tone: "stopped", text: "Stopped" } : { tone: "running" };
}

/** The changes card after a finished turn's last message, when it edited files (decisions 0117, 0150). */
function changesRow({ edits, editId }: Turn): ChatEntry[] {
  return editId === undefined || edits.size === 0
    ? []
    : [changesCard(`changes-${editId}`, [...edits.values()])];
}

/**
 * A finished turn keeps everything in place (decision 0150): the agent's text and each run where they happened, then
 * the plan row, then the answer, the messages after its last step, whose last message says how long the turn took
 * when it did any work; the changes card follows. A turn still running puts its plan row last.
 */
function finishTurn(turn: Turn, finished: boolean, plan: ChatEntry | undefined): ChatEntry[] {
  const { chat, start, end } = turn;
  const board = plan ? [plan] : [];
  if (!finished) return [...chat, ...board];
  const answerFrom = chat.findLastIndex((entry) => entry.kind !== "markdown") + 1;
  // The turn's entries were made here, so marking the answer in place touches nothing shared.
  const answer = chat.slice(answerFrom);
  for (const entry of answer) if (entry.kind === "markdown") entry.answer = true;
  const last = answer.at(-1);
  if (last?.kind === "markdown" && answerFrom > 0) last.worked = workedFor(start, end);
  return [...chat.slice(0, answerFrom), ...board, ...answer, ...changesRow(turn)];
}

/** "Worked 4m 12s", from the user's message to the turn's last record; "Worked" when either time is missing. */
export function workedFor(start: string | undefined, end: string | undefined): string {
  const ms = start && end ? Date.parse(end) - Date.parse(start) : Number.NaN;
  if (!Number.isFinite(ms) || ms < 0) return "Worked";
  return `Worked ${shortDuration(ms)}`;
}

/** How long something took as the desktop boards write it: `12s`, `4m 12s`, `1h 5m`; at least `1s`. */
export function shortDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const parts = h > 0 ? [`${h}h`, `${m}m`] : m > 0 ? [`${m}m`, `${s}s`] : [`${s}s`];
  return parts.join(" ");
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
        ...(entry.command && { command: entry.command }),
        ...(entry.detail && { detail: entry.detail }),
        ...(agent ? subagentNotice(entry, agent) : entry.result && { preview: entry.result }),
        tone: entry.tone,
        time: clockTime(entry.at),
      };
    }
    case "user":
      return { kind: "user", id: entry.id, text: entry.text, time: clockTime(entry.at) };
    case "assistant":
      return { kind: "markdown", id: entry.id, text: entry.text, time: clockTime(entry.at) };
    case "compaction":
      return {
        kind: "compaction",
        id: entry.id,
        text: entry.text,
        time: clockTime(entry.at),
        ...(entry.tokens !== undefined && { tokens: entry.tokens }),
      };
    case "new_conversation":
      return {
        kind: "separator",
        id: entry.id,
        label: "New conversation",
        time: clockTime(entry.at),
      };
  }
}
