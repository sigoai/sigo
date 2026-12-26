import type { BotAvatarSliceVm, InboxTargetVm, TerminalTargetVm } from "./sidebar-inbox.d.ts";

export interface InboxJumpResultVm {
  /** What opened, or `null` when nothing was waiting. */
  readonly target: InboxTargetVm | null;
  readonly paneId: string;
  readonly isPeek: boolean;
}

export interface HandoffStateVm {
  readonly phase: string;
  readonly away: boolean;
  readonly focusedCoreId: string;
  readonly focusedTerminalId: string;
  readonly focusedSinceMs: number;
  readonly handoffActive: boolean;
  readonly handoffTerminalId: string;
  readonly handoffTitle: string;
  readonly handoffLeftAt: number;
  readonly handoffExpiresAt: number;
  readonly focusReportsSent: number;
  readonly presenceReportsSent: number;
  readonly revision: number;
}

export interface InboxDeviceApproval {
  readonly environmentId: string;
  readonly deviceId: string;
  readonly name: string;
  readonly code: string;
  readonly expiresAtMs: number;
}

export type CannotLendReasonVm =
  | "noConversation"
  | "conversationUnknown"
  | "agentTooNew"
  | "remoteMachine"
  | "noBotHere"
  | "alreadyLent"
  | "startedByBot"
  | "noAgent"
  | "other";

export interface LendingBotVm {
  readonly botId: string;
  readonly name: string;
  readonly avatar: BotAvatarSliceVm;
  /** Without a working model, every question of the agent goes to the person. */
  readonly modelReady: boolean;
}

export interface LendableVm {
  /** `null` or left out when the terminal can be lent. */
  readonly reason?: CannotLendReasonVm | null;
  readonly agentName: string;
  readonly machineName: string;
  readonly permissionMode: "asks" | "mayActWithoutAsking" | "doesNotAsk" | "unknown";
  /** The Bot that a terminal was lent to last comes first. */
  readonly bots: readonly LendingBotVm[];
  readonly loan?: {
    readonly botName: string;
    readonly since: number;
    readonly lentOn: string;
  } | null;
}

export interface SigoInboxModule {
  deviceApprovals(): Promise<readonly InboxDeviceApproval[]>;
  approveDevice(
    environmentId: string,
    deviceId: string,
    code: string,
    expiresAtMs: number,
  ): Promise<boolean>;
  /**
   * Decides on the Computer that asked, and gives the state its Host reports. Rejects without
   * sending anything when that Computer is not connected.
   */
  decideOperationApproval(
    environmentId: string,
    requestId: string,
    decision: "approve" | "decline",
  ): Promise<string>;
  openEntry(target: InboxTargetVm): Promise<InboxJumpResultVm>;
  markTerminal(target: TerminalTargetVm, action: string): Promise<void>;
  /** Ends the program on the Computer that runs it, and takes its entry out of the list. */
  endTerminal(target: TerminalTargetVm): Promise<void>;
  /** Says whether a terminal can be lent, and to which Bots. It changes nothing. */
  checkLendable(target: TerminalTargetVm): Promise<LendableVm>;
  /** The same operation lends once, so it can be sent again after `unconfirmed`. */
  lendTerminal(
    target: TerminalTargetVm,
    botId: string,
    operationId: string,
  ): Promise<"lent" | "refused" | "unconfirmed">;
  /** Rejects with what to do when the Computer did not confirm it. */
  takeBackTerminal(target: TerminalTargetVm, operationId: string): Promise<void>;
  /** Deletes a Bot on the Computer that owns it, and closes its page. */
  deleteBot(environmentId: string, botId: string): Promise<void>;
  handoffState(): Promise<HandoffStateVm>;
}
