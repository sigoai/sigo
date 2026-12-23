/**
 * Sidebar Inbox projection slice types (`SigoProjection.sidebarInbox()`).
 *
 * Ownership: `SIGO-1105` (unified cross-computer Inbox section).
 */
export interface InboxAgentRequestSliceVm {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly createdAt: number;
  readonly turn: number;
  readonly blockedAt: number;
}

export interface InboxPermissionOptionSliceVm {
  readonly key: string;
  readonly text: string;
}

export interface InboxPermissionPromptSliceVm {
  readonly question: string;
  readonly command: string | null;
  readonly options: readonly InboxPermissionOptionSliceVm[];
  readonly escape: string | null;
}

export interface ExplainerOperationApprovalSliceVm {
  readonly id: string;
  readonly version: number;
  readonly thumbnail: boolean;
  readonly workspaceName: string | null;
  readonly memberCount: number | null;
}

export interface OperationApprovalSliceVm {
  readonly id: string;
  readonly origin: string;
  readonly agent: string;
  readonly environmentId: string;
  readonly computerName: string;
  readonly computerOffline: boolean;
  readonly coreId: string;
  readonly terminalId: string;
  readonly action: string;
  readonly target: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly state: string;
  readonly decidedBy: string | null;
  readonly explainer: ExplainerOperationApprovalSliceVm | null;
}

export interface TerminalTargetVm {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
}

export interface BotTaskTargetVm {
  readonly environmentId: string;
  readonly botId: string;
  readonly taskId: string;
}

/** What an Inbox item opens. Terminal marks accept only `TerminalTargetVm`. */
export type InboxTargetVm =
  | ({ readonly kind: "terminal" } & TerminalTargetVm)
  | ({ readonly kind: "botTask" } & BotTaskTargetVm);

export interface BotAvatarSliceVm {
  readonly seed: number;
  readonly tone: number;
}

export interface InboxGroupSliceVm {
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
}

export interface InboxEntrySliceVm {
  readonly target: InboxTargetVm;
  /** Set on Bot task rows only. */
  readonly botAvatar: BotAvatarSliceVm | null;
  readonly computerName: string;
  readonly computerOffline: boolean;
  /** Space name of a terminal row, or Bot name of a Bot task row. */
  readonly spaceName: string;
  readonly group: string;
  readonly state: string;
  readonly title: string;
  readonly agent: string;
  readonly kind: string;
  readonly message: string | null;
  readonly progress: number | null;
  readonly cwd: string;
  readonly parentCoreId: string | null;
  readonly parentTerminalId: string | null;
  readonly depth: number;
  readonly unread: boolean;
  readonly muted: boolean;
  readonly snoozed: boolean;
  readonly pinned: boolean;
  readonly since: number;
  readonly turn: number;
  readonly request: InboxAgentRequestSliceVm | null;
  readonly permission: InboxPermissionPromptSliceVm | null;
}

export interface InboxFallbackTerminalSliceVm {
  readonly target: InboxTargetVm;
  readonly title: string;
}

/** One Computer where no terminal has reported agent status yet. */
export interface InboxFallbackSliceVm {
  readonly environmentId: string;
  readonly computerName: string;
  readonly computerOffline: boolean;
  readonly terminals: readonly InboxFallbackTerminalSliceVm[];
}

export interface InboxHandoffSliceVm {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly leftAt: number;
  readonly expiresAt: number;
}

export interface SidebarInboxSliceVm {
  readonly connected: boolean;
  readonly inboxCollapsed: boolean;
  readonly needsYouCount: number;
  readonly fallback: readonly InboxFallbackSliceVm[];
  readonly groups: readonly InboxGroupSliceVm[];
  readonly entries: readonly InboxEntrySliceVm[];
  readonly approvals: readonly OperationApprovalSliceVm[];
  readonly handoff: InboxHandoffSliceVm | null;
}
