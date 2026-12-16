import type { ChatEntry, ChatTool } from "./chat-view-types.ts";

/** Kinds a group counts, in the order its line names them (decision 0101). Thinking is never counted. */
const COUNTED = [
  { kind: "command", verb: "ran", one: "command", many: "commands" },
  { kind: "file", verb: "read", one: "file", many: "files" },
  { kind: "edit", verb: "edited", one: "file", many: "files" },
  { kind: "search", verb: "searched for", one: "pattern", many: "patterns" },
  { kind: "other", verb: "used", one: "tool", many: "tools" },
] as const;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface ChatToolGroupSummary {
  /** What ran, counted by kind: "Ran 3 commands, read 1 file". */
  readonly label: string;
  /** The call running now, named after the counts while the group is live. */
  readonly current?: string | undefined;
  readonly currentIsCommand: boolean;
  /** How many calls failed or were stopped, after the counts: "(1 failed, 1 stopped)" (decision 0150). */
  readonly outcome?: string | undefined;
}

/** The folded line of a run of tool calls: finished calls by kind, the running call, failures (decisions 0101, 0150). */
export function chatToolGroupSummary(tools: readonly ChatTool[]): ChatToolGroupSummary {
  const finished = tools.filter(
    ({ kind, status }) => kind !== "thinking" && status !== "running" && status !== "interrupted",
  );
  const parts: string[] = COUNTED.flatMap(({ kind, verb, one, many }) => {
    const n = finished.filter((tool) => tool.kind === kind).length;
    return n === 0 ? [] : [`${verb} ${count(n, one, many)}`];
  });
  const running = tools.filter(({ status }) => status === "running");
  const first = running[0];
  if (parts.length === 0) {
    if (tools.every(({ kind }) => kind === "thinking"))
      parts.push(`thought ${count(tools.length, "time", "times")}`);
    else if (first) parts.push(`running ${count(running.length, "tool", "tools")}`);
    else parts.push(count(tools.length, "tool call", "tool calls"));
  }
  const label = parts.join(", ");
  const failed = tools.filter(({ status }) => status === "failed").length;
  const stopped = tools.filter(({ status }) => status === "interrupted").length;
  const outcomes = [failed > 0 && `${failed} failed`, stopped > 0 && `${stopped} stopped`].filter(
    (part): part is string => typeof part === "string",
  );
  return {
    label: label.charAt(0).toUpperCase() + label.slice(1),
    // A command reads by itself; other calls need their subject ("Read" alone says nothing).
    current:
      first &&
      (first.kind === "command"
        ? first.label
        : [first.label, first.summary].filter(Boolean).join(" ")),
    currentIsCommand: first?.kind === "command",
    ...(outcomes.length > 0 && { outcome: `(${outcomes.join(", ")})` }),
  };
}

/** Entries that are the agent's process rather than its text. */
const RUN_KINDS: ReadonlySet<ChatEntry["kind"]> = new Set(["tools", "subagent"]);

/**
 * While the agent works, the run in progress leaves the stream for the live row, which opens to it (decision 0150):
 * the calls at the end of the stream, after the agent last wrote. Runs the agent has written after stay in place.
 */
export function splitLiveRun(entries: readonly ChatEntry[]): {
  stream: readonly ChatEntry[];
  run: readonly ChatEntry[];
} {
  let from = entries.length;
  while (from > 0 && RUN_KINDS.has(entries[from - 1]?.kind ?? "separator")) from -= 1;
  return { stream: entries.slice(0, from), run: entries.slice(from) };
}
