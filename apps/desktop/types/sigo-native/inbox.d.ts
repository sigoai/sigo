import type { InboxTargetVm, TerminalTargetVm } from "./sidebar-inbox.d.ts";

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
  /** Answers a question with the keys of an option. Any status but `"Sent"` means it is gone. */
  reply(
    coreId: string,
    terminalId: string,
    createdAt: number,
    turn: number,
    blockedAt: number,
    keysJson: string,
  ): Promise<string>;
  handoffState(): Promise<HandoffStateVm>;
}
