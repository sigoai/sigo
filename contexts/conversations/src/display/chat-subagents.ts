import type { ConversationEntry } from "../contract.ts";
import { clockTime, spanMs, type ToolCall, type ToolResult } from "./chat-tools.ts";
import { callVerb } from "./chat-verbs.ts";
import type { ChatSubagent, ChatSubagentStatus, ChatSubagentTool } from "./chat-view-types.ts";

// Subagents in the Chat view (decision 0089): the group an Agent call becomes, its nested tools, and the notice a
// background subagent's finish becomes.

type Notice = Extract<ConversationEntry, { kind: "notice" }>;

const NOTICE_STATUS: Record<Notice["tone"], ChatSubagentStatus> = {
  done: "done",
  failed: "failed",
  stopped: "interrupted",
  // Hooks and blocked messages never finish a subagent (only finishes name one); mapped to keep the record total.
  hook: "done",
  blocked: "failed",
};

/**
 * The group for an Agent call. A background subagent runs until its finish notice arrives, whatever turn that lands
 * in; any other runs until its call gets a result, or until its turn ends without one.
 */
export function subagentGroup(
  call: ToolCall,
  {
    result,
    nested,
    notice,
    turnEnded,
    stopped = false,
  }: {
    result: ToolResult | undefined;
    /** The subagent's own tool calls and results, tagged with this call. */
    nested: readonly ConversationEntry[];
    notice: Notice | undefined;
    turnEnded: boolean;
    /** The agent stopped this background subagent itself (a call that `stops` it), which writes no notice (0121). */
    stopped?: boolean;
  },
): ChatSubagent {
  const background = result?.background === true;
  const status: ChatSubagentStatus = background
    ? notice
      ? NOTICE_STATUS[notice.tone]
      : stopped
        ? "interrupted"
        : "running"
    : (result?.status ?? (turnEnded ? "interrupted" : "running"));
  const calls: ToolCall[] = [];
  const results = new Map<string, ToolResult>();
  for (const entry of nested) {
    if (entry.kind === "tool_call") calls.push(entry);
    else if (entry.kind === "tool_result") results.set(entry.toolUseId, entry);
  }
  const finish = background ? notice : result;
  // shortcut: a running subagent's time is as of its latest record, not a ticking clock; tick it if users ask.
  const ms = finish?.durationMs ?? spanMs(call.at, nested.at(-1)?.at);
  const toolCount = finish?.toolCount ?? calls.length;
  const meta = [
    background ? "Background" : "",
    plural(toolCount, "tool"),
    ms === undefined ? "" : agentDuration(ms),
  ];
  const running = status === "running";
  const last = calls.at(-1);
  const report = background ? notice?.result : result?.text || undefined;
  return {
    type: agentType(call),
    task: call.text,
    meta: meta.filter(Boolean).join(" · "),
    toolCount,
    ...(ms !== undefined && { durationMs: ms }),
    status,
    ...(background && { background }),
    ...(running && last && { activity: { verb: verbOf(last), subject: subjectOf(last) } }),
    ...(background && notice && { finished: { time: clockTime(notice.at), notice: notice.id } }),
    tools: calls.map((nestedCall) =>
      nestedTool(nestedCall, results.get(nestedCall.toolUseId), running),
    ),
    ...(report && { result: report }),
  };
}

/** A background subagent's finish, named by its type: "Review finished · in the background, 1 m 12 s". */
export function subagentNotice(
  notice: Notice,
  call: ToolCall,
): { text: string; detail: string; preview?: string } {
  const verb = notice.tone === "done" ? "finished" : notice.tone;
  const took = notice.durationMs === undefined ? "" : `, ${agentDuration(notice.durationMs)}`;
  return {
    text: `${agentType(call)} ${verb}`,
    detail: `in the background${took}`,
    ...(notice.result && { preview: notice.result }),
  };
}

/** A nested tool line: what it is and its one-line result, from the summary line its result kept. */
function nestedTool(
  call: ToolCall,
  result: ToolResult | undefined,
  running: boolean,
): ChatSubagentTool {
  const status = result?.status ?? (running ? "running" : "interrupted");
  const command = call.tool === "command";
  const exit = result?.exitCode === undefined ? "" : `Exit ${result.exitCode}`;
  const facts = {
    running: "",
    interrupted: "Interrupted",
    failed: [exit, result?.text ?? ""].filter(Boolean).join(" · ") || "Failed",
    done: result ? doneFacts(call, result) : "",
  }[status];
  return {
    id: call.id,
    // Past tense once settled, as on a tool row (decision 0151); a command names itself after its verb.
    label: callVerb(call, status) ?? verbOf(call),
    ...(command && { command: firstLine(call.text) }),
    summary: [command ? "" : subjectOf(call), facts].filter(Boolean).join(" · "),
    status,
  };
}

function doneFacts(call: ToolCall, result: ToolResult): string {
  switch (call.tool) {
    case "command":
      return result.text || "No output";
    case "file":
      return plural(result.totalLines ?? result.lineCount, "line");
    case "edit":
      return `+${result.added ?? 0} −${result.removed ?? 0}`;
    case "search":
      return plural(result.lineCount, "result");
    case "agent":
    case "other":
      return "";
  }
}

/** What a tool call does, as a verb: the command tool's own name, `Read`, `Search`, or an MCP tool's name. */
function verbOf(call: ToolCall): string {
  switch (call.tool) {
    case "command":
      return call.name;
    case "file":
      return "Read";
    case "edit":
      return call.creates ? "Write" : "Edit";
    case "search":
      return "Search";
    case "agent":
      return agentType(call);
    case "other":
      // MCP tools are named `mcp__<server>__<tool>`; the tool part says what it does.
      return call.name.split("__").at(-1) || call.name;
  }
}

function subjectOf(call: ToolCall): string {
  if (call.tool === "search")
    return call.scope ? `"${call.text}" in ${call.scope}` : `"${call.text}"`;
  return firstLine(call.text);
}

function agentType(call: ToolCall): string {
  return call.agentType || "Agent";
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

/** How long a subagent ran, as the board writes it: `31 s`, `1 m 12 s`, `2 m`, `1 h 5 m`. */
function agentDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} m ${seconds % 60} s` : `${minutes} m`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} m` : `${minutes / 60} h`;
}

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}
