// The Local Tasks of one Bot as rows: in its conversation, and beside it on `Tasks` (decision 0225). The same state has
// the same words everywhere.
import { cutAttachmentName } from "./attachment-view.ts";
import type { BotAgentDriver } from "./core-schemas.ts";
import type { CapturedChanges, DeliveryPreview } from "./delivery-evidence.ts";
import type { LocalTask, TaskAttempt } from "./local-tasks.ts";

/** One result, by what `View all changes` needs to open it. */
export interface LocalTaskResultRow {
  readonly taskId: string;
  readonly attemptId: string;
  readonly revision: number;
  readonly title: string;
  readonly presentedAt: number;
  /** Set when Sigo captured the changed files. */
  readonly captured?: CapturedChanges;
  readonly preview?: DeliveryPreview;
}

export interface LocalTaskRow {
  readonly id: string;
  readonly title: string;
  /** What is true of it now, in one sentence. Unset when its name says enough. */
  readonly line?: string;
  /** The sign of the sidebar. Unset while it stands still and needs nobody. */
  readonly sign?: "needs" | "working";
  /** Whose mark it has. `unknown` works in a terminal that a person lent; unset, nobody has it yet. */
  readonly agent?: BotAgentDriver | "unknown";
}

export interface LocalTaskHome {
  /** What goes on, what needs the owner first. */
  readonly now: readonly LocalTaskRow[];
  readonly notStarted: readonly LocalTaskRow[];
  /** The last finished first. */
  readonly done: readonly LocalTaskRow[];
}

export interface LocalTaskRowContext {
  /** The agent that this Bot gives its Tasks to. */
  readonly agent: BotAgentDriver;
  readonly now: number;
  /** The computer of the Bot, while it cannot be reached. */
  readonly offline?: string | undefined;
}

const AGENT_NAMES: Readonly<Record<BotAgentDriver, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

/** The agent of an Attempt. Sigo does not record which one works in a terminal that was lent. */
export function agentOf(
  attempt: TaskAttempt | undefined,
  agent: BotAgentDriver,
): BotAgentDriver | "unknown" {
  return attempt?.lentTerminal ? "unknown" : agent;
}

export function agentLabel(agent: BotAgentDriver | "unknown"): string {
  return agent === "unknown" ? "The agent" : AGENT_NAMES[agent];
}

function untouched({ state, attempts }: LocalTask): boolean {
  return state === "nobody_working" && attempts.length === 0;
}

/** A canceled Task is in none of the lists. */
export function localTaskHome(
  tasks: readonly LocalTask[],
  context: LocalTaskRowContext,
): LocalTaskHome {
  const rows = tasks.map((task) => ({ task, row: localTaskRow(task, context) }));
  const pick = (belongs: (task: LocalTask) => boolean) =>
    rows.filter(({ task }) => belongs(task)).map(({ row }) => row);
  return {
    now: [
      ...pick(({ state }) => state === "needs_you"),
      ...pick(({ state }) => state === "working"),
      ...pick((task) => task.state === "nobody_working" && !untouched(task)),
    ],
    notStarted: pick(untouched),
    done: tasks
      .filter(({ state }) => state === "done")
      .toSorted((a, b) => (acceptedAt(b) ?? 0) - (acceptedAt(a) ?? 0))
      .map((task) => localTaskRow(task, context)),
  };
}

export function localTaskRow(task: LocalTask, context: LocalTaskRowContext): LocalTaskRow {
  const { id, title, attempts, state } = task;
  const last = attempts.at(-1);
  const row = { id, title };
  if (state === "done" || state === "canceled") return row;
  const agent = last && last.state !== "queued" && { agent: agentOf(last, context.agent) };
  return { ...row, ...agent, ...taskNow(task, context) };
}

function taskNow(
  { state, openDecisions, attachments, attempts, coreUnreachable, lent }: LocalTask,
  { agent, now, offline }: LocalTaskRowContext,
): Pick<LocalTaskRow, "line" | "sign"> {
  const attempt = attempts.at(-1);
  if (state === "needs_you") {
    const review = openDecisions[0]?.kind === "review";
    return { sign: "needs", line: review ? "Ready for you to look at" : "Needs your answer" };
  }
  if (state === "nobody_working")
    return attempts.length > 0 ? { line: "Nobody is working on it" } : {};
  if (offline) return { line: `Goes on when ${offline} is back` };
  if (coreUnreachable) return { line: "Goes on when its terminal is back" };
  // The card of a loan has its own words for its message field.
  if (attempt?.messageWaits && !(lent?.inUse && lent.giving === "waits_for_field"))
    return {
      sign: "needs",
      line:
        attempt.messageWaits === "unsent_text"
          ? "Finish what you typed in its terminal"
          : "Look at its terminal to go on",
    };
  if (attempt?.state === "queued") return { line: waitsForFiles(attachments) ?? "Starts next" };
  if (attempt?.state === "waiting_for_limit")
    return {
      line:
        attempt.limitResetsAt === undefined
          ? "Your plan is used up for now"
          : `Your plan is used up until ${clockTime(attempt.limitResetsAt, now)}`,
    };
  return { sign: "working", line: `${agentLabel(agentOf(attempt, agent))} is working on it` };
}

const LONGEST_FILE_NAME = 34;

/** An agent starts when every file of its Task is on the computer, or will not come. */
function waitsForFiles(attachments: LocalTask["attachments"]): string | undefined {
  const [first, ...more] = (attachments ?? []).filter(
    ({ attachment }) => attachment.bytes.state === "awaited",
  );
  if (!first) return undefined;
  if (more.length > 0) return `Waits for ${String(more.length + 1)} files`;
  // The name is from outside, so its direction is isolated.
  return `Waits for \u2068${cutAttachmentName(first.attachment.name, LONGEST_FILE_NAME)}\u2069`;
}

/** Another day than today is named. */
function clockTime(at: number, now: number): string {
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  return new Date(at).toLocaleString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    ...(!sameDay && { month: "short", day: "numeric" }),
  });
}

function acceptedAt({ acceptedRevision, revisions }: LocalTask): number | undefined {
  return revisions.find(({ number }) => number === acceptedRevision)?.answeredAt;
}

/** The newest result of a Task that is still open or was accepted. */
export function localTaskResult(task: LocalTask): LocalTaskResultRow | undefined {
  const revision = task.revisions.findLast(
    ({ review }) => review === "open" || review === "accepted",
  );
  if (!revision) return undefined;
  const evidence = task.attempts.find(({ id }) => id === revision.attemptId)?.evidence;
  return {
    taskId: task.id,
    attemptId: revision.attemptId,
    revision: revision.number,
    title: task.title,
    presentedAt: revision.presentedAt,
    ...(evidence?.changes.kind === "captured" && { captured: evidence.changes }),
    ...(evidence?.preview && { preview: evidence.preview }),
  };
}
