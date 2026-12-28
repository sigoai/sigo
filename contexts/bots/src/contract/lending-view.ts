// What the cards about Lent terminals show in the conversation of a Bot (design decision 0209, board
// BotLendCard). They ask for nothing, so nothing here counts as `Needs you`.
import { candidateNote, lendingSentence, lentFor } from "@sigo/commands/lending";

import { formatBotRelativeTime } from "./bot-helpers.ts";
import type { LendCandidate, LendProposal, LentTerminal, LentWork } from "./lending.ts";
import type { LocalTask, TaskAttempt } from "./local-tasks.ts";
import type { TaskWordsView } from "./task-details.ts";

export interface LendCardContext {
  readonly now: number;
  readonly botName: string;
  /** The computer of the Bot. */
  readonly computer: string;
  readonly offline: boolean;
  /** What the other devices call this one. */
  readonly deviceLabel: string;
}

/** What this client knows of a terminal from `Agents`. */
export interface TerminalOnScreen {
  readonly space?: string | undefined;
  /** Such as `Needs you`. */
  readonly state?: string | undefined;
}

export interface CandidateView {
  readonly key: string;
  readonly terminal: LentTerminal;
  readonly title: string;
  /** The key of its mark. */
  readonly agent: string;
  readonly place: string;
  /** What guardrails do not see. */
  readonly note?: string;
  /** Why this one was not lent. */
  readonly problem?: string;
  readonly off: boolean;
}

export type ProposalView =
  | { readonly kind: "settled"; readonly title: string; readonly note: string }
  | { readonly kind: "none"; readonly title: string; readonly about: string }
  | {
      readonly kind: "pick";
      readonly title: string;
      readonly about: string;
      readonly rows: readonly CandidateView[];
      /** Why another one is missing. */
      readonly others?: string;
      readonly offline?: string;
    };

/** It still asks which terminal to lend. */
export type OpenProposalView = Exclude<ProposalView, { kind: "settled" }>;

export const lentTerminalKey = ({ coreId, terminalId }: LentTerminal): string =>
  JSON.stringify([coreId, terminalId]);

export function proposalView(
  proposal: LendProposal,
  context: LendCardContext,
  onScreen: {
    /** The Task that the proposal led to. */
    readonly task?: LocalTask | undefined;
    readonly terminal: (candidate: LendCandidate) => TerminalOnScreen | undefined;
    /** What a click on a row led to when it did not lend it, by `lentTerminalKey`. */
    readonly problems: ReadonlyMap<string, LendProblem>;
    readonly lending?: LentTerminal | undefined;
  },
): ProposalView {
  const { botName, computer, deviceLabel, now, offline } = context;
  if (proposal.state === "lent") {
    const lent = onScreen.task?.lent;
    const at = formatBotRelativeTime(lent?.lentAt ?? proposal.createdAt, now);
    const elsewhere = lent?.lentOn && lent.lentOn !== deviceLabel;
    return {
      kind: "settled",
      title: lent?.terminalTitle ?? "a terminal",
      note: elsewhere ? `on ${lent.lentOn} \u00b7 ${at}` : at,
    };
  }
  const others = proposal.remote
    .map(
      ({ machineName, title }) =>
        `${title} cannot be lent here. It is on ${machineName || "another machine"}, and ${botName} looks after terminals on ${computer} only.`,
    )
    .join(" ");
  if (proposal.candidates.length === 0) {
    const none = `No agent that can be lent is at work on ${computer}. Start one and lend it, or tell ${botName} what to do and it starts one itself.`;
    return {
      kind: "none",
      title: "No terminal here can be lent",
      about: others ? `${others} ${none}` : none,
    };
  }
  return {
    kind: "pick",
    title: `Which terminal should ${botName} look after?`,
    about: lendingSentence(botName, "that agent"),
    rows: proposal.candidates.map((candidate) => {
      const key = lentTerminalKey(candidate.terminal);
      const shown = onScreen.terminal(candidate);
      const folder = candidate.directory.split("/").findLast((part) => part !== "") ?? "";
      const note = candidateNote(candidate.permissionMode);
      const problem = onScreen.problems.get(key);
      return {
        key,
        terminal: candidate.terminal,
        title: candidate.title || "Untitled terminal",
        agent: candidate.agentName.toLowerCase().replaceAll(" ", "-"),
        place: [shown?.space ?? folder, shown?.state].filter(Boolean).join(" \u00b7 "),
        ...(note && { note }),
        ...(problem && { problem: problem.text }),
        off: offline || problem?.final === true || onScreen.lending !== undefined,
      };
    }),
    ...(others && { others }),
    ...(offline && { offline: `You can lend a terminal when ${computer} is back.` }),
  };
}

/** Why a terminal was not lent, in one line for its row. */
export interface LendProblem {
  readonly text: string;
  /** Trying again cannot help. */
  readonly final: boolean;
}

export interface LendTaskView extends TaskWordsView {
  /** Such as `Task for SIGO-13 wrap-up`. */
  readonly what: string;
  readonly time: string;
  readonly phase: "reading" | "written" | "ended";
  /** When the agent gets the Task, or what became of the loan. */
  readonly says?: string;
}

/** Undefined for a Task without a loan, or one that is over. */
export function lendTaskView(task: LocalTask, context: LendCardContext): LendTaskView | undefined {
  const { lent } = task;
  if (!lent || task.state === "done" || task.state === "canceled") return undefined;
  const { botName, computer, now, offline } = context;
  const reading = lent.inUse && lent.giving === "drafting";
  return {
    what: `Task for ${lent.terminalTitle || "a terminal"}`,
    time: formatBotRelativeTime(lent.lentAt, now),
    phase: reading ? "reading" : lent.inUse ? "written" : "ended",
    version: task.requirementsVersion,
    title: task.title,
    about: aboutOf(task.description),
    checks: task.checklist,
    // What the agent has by now is not known while its computer is away.
    ...(offline
      ? { offline: `You can change this or take the terminal back when ${computer} is back.` }
      : { says: lendTaskSays(task, lent, botName, now) }),
  };
}

/** Only the last Attempt in the terminal can have lost it. A person takes back what is still there. */
function lostTerminal({ attempts }: LocalTask, { terminal }: LentWork): boolean {
  const last = attempts.findLast(
    ({ lentTerminal }) =>
      lentTerminal && lentTerminalKey(lentTerminal) === lentTerminalKey(terminal),
  );
  return last?.failure === "terminal_gone";
}

export function lendTaskSays(
  task: LocalTask,
  lent: LentWork,
  botName: string,
  now: number,
): string {
  const { giving, givenAt, inUse } = lent;
  if (!inUse)
    return lostTerminal(task, lent)
      ? "The agent in this terminal has ended, so nobody works on this Task now. Lend it a terminal again, or cancel it."
      : task.state === "working"
        ? "You took the terminal back. The agent is still working on this Task."
        : "You took the terminal back. This Task is assigned to you.";
  switch (giving) {
    case "drafting":
      return `${botName} already answers this agent.`;
    case "waits_for_agent":
      return "The agent gets this when it next waits for a message. Until then it goes on with what it does.";
    case "waits_for_field":
      return "Your text is in the message field of the terminal. The agent gets this Task after you send or clear it.";
    case "given":
      return `The agent got this ${lentFor(givenAt ?? now, now)} ago.`;
  }
}

/** Under the changes in the Review of work in a Lent terminal: the person may have edited there too. */
export function lentChangesNote({ lentTerminal, evidence }: TaskAttempt): string | undefined {
  const changes = evidence?.changes;
  if (!lentTerminal || changes?.kind !== "captured" || changes.totalFiles === 0) return undefined;
  return "Counted from when you lent the terminal. Your own edits since then may be among them.";
}

const CHECK = /^\s*[-*+]\s+\[[ xX]\]\s+\S/;
const FENCE = /^\s*(```|~~~)/;

/** The description without the lines of its checklist, which `LocalTask.checklist` holds. */
export function aboutOf(description: string): string {
  let fence: string | undefined;
  return description
    .split("\n")
    .filter((line) => {
      const mark = FENCE.exec(line)?.[1];
      if (mark) {
        if (fence === undefined) fence = mark;
        else if (fence === mark) fence = undefined;
        return true;
      }
      return fence !== undefined || !CHECK.test(line);
    })
    .join("\n")
    .trim();
}

/** A description that ends in one line for each thing to check. Empty lines are left out. */
export function withChecklist(about: string, checks: readonly string[]): string {
  const items = checks
    .map((check) => check.replaceAll(/\s+/g, " ").trim())
    .filter((check) => check !== "")
    .map((check) => `- [ ] ${check}`)
    .join("\n");
  return [about.trim(), items].filter((part) => part !== "").join("\n\n");
}
