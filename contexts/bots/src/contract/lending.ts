import type { Lendable } from "@sigo/commands/lending";

import type { LocalTask } from "./local-tasks.ts";
import type { BotAvatar } from "./presets.ts";

export interface LentTerminal {
  readonly coreId: string;
  readonly terminalId: string;
}

/** Whether the agent has the Task as it reads now. */
export type RequirementsGiving =
  /** The Bot reads the conversation and writes the Task. */
  | "drafting"
  | "waits_for_agent"
  /** The person has text in the message field of the terminal, which Sigo does not replace. */
  | "waits_for_field"
  | "given";

/** The loan of a terminal for a Task (ADR-0104). */
export interface LentWork {
  readonly terminal: LentTerminal;
  /** The title of the terminal when it was lent. */
  readonly terminalTitle: string;
  /** The loan goes on. */
  readonly inUse: boolean;
  readonly lentAt: number;
  /** The device it was lent on. Empty when it did not say. */
  readonly lentOn: string;
  readonly giving: RequirementsGiving;
  readonly givenAt?: number;
}

export interface LendingBot {
  readonly botId: string;
  readonly name: string;
  readonly avatar: BotAvatar;
  readonly modelReady: boolean;
}

/** What the computer says about a terminal that a person wants to lend. */
export type TerminalLendable = Lendable<LendingBot>;

export interface LendCandidate {
  readonly terminal: LentTerminal;
  readonly title: string;
  readonly agentName: string;
  readonly directory: string;
  readonly permissionMode: TerminalLendable["permissionMode"];
}

/** Terminals that a Bot offers to look after. Nothing is lent until the person chooses one. */
export interface LendProposal {
  readonly id: string;
  readonly state: "open" | "lent";
  readonly candidates: readonly LendCandidate[];
  /** On a Remote machine, where no Bot can look after them. */
  readonly remote: readonly { readonly title: string; readonly machineName: string }[];
  /** The Task it led to, when it is `lent`. */
  readonly taskId?: string;
  readonly createdAt: number;
}

/** `operationId` is made up once per click, so sending it again changes nothing. */
export interface LendTerminalRequest {
  readonly terminal: LentTerminal;
  readonly botId: string;
  /** Lends for a Task that exists. Without it, the Bot writes a new one. */
  readonly taskId?: string;
  readonly proposalId?: string;
  /** What the other devices call this one. */
  readonly deviceLabel: string;
  readonly operationId: string;
}

export interface TakeBackTerminalRequest {
  readonly terminal: LentTerminal;
  readonly operationId: string;
}

/** What a computer lists of one Bot. */
export interface LocalTaskList {
  readonly tasks: readonly LocalTask[];
  /** The terminals that the Bot offers to look after, and the offers that led to a Task. */
  readonly proposals: readonly LendProposal[];
}
