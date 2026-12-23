/**
 * Pure acyclic view-model types for native Chat snapshots delivered from
 * `sigo-conversation-client` via `SigoChat` (ADR-0086, ADR-0087, SIGO-1108).
 */

export {
  parseConversationSnapshot,
  parseViewModeMap,
  reconcileChatRows,
} from "./snapshot-parser.ts";

import type { LimitsAgent } from "./chat-usage.ts";

export type PaneViewMode = "terminal" | "chat";
export type ChatDetailMode = "normal" | "detailed";

export interface PlanTaskVm {
  readonly key: string;
  readonly text: string;
  readonly activeLabel: string | null;
  readonly status: string;
}

export interface ChatToolCallRowVm {
  readonly id: string;
  readonly toolUseId: string;
  readonly toolKind: string;
  readonly name: string;
  readonly title: string;
  readonly what: string;
  readonly text: string;
  readonly output: string;
  readonly file: string | null;
  readonly diffPatch: string | null;
  readonly diffAdded: number;
  readonly diffRemoved: number;
  readonly status: string;
  readonly exitCode: number | null;
  readonly lineCount: number;
  readonly durationMs: number | null;
}

export interface ChangedFileVm {
  readonly name: string;
  readonly dir: string;
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly diffPatch?: string | null;
}

export interface BackgroundWorkVm {
  readonly id: string;
  readonly name: string;
  readonly desc: string;
  readonly meta: string;
  readonly latest: string;
  readonly status: "running" | "done" | "failed";
}

export interface LiveActivityCallVm {
  readonly id: string;
  readonly verb: string;
  readonly what: string;
  readonly background?: boolean;
}

export interface LiveActivityVm {
  readonly step: string;
  readonly elapsedLabel: string;
  readonly agentCount: number;
  readonly calls: readonly LiveActivityCallVm[];
}

export interface QueuedMessageVm {
  readonly id: string;
  readonly text: string;
}

export type OperationApprovalState =
  | "pending"
  | "approved"
  | "declined"
  | "expired"
  | "unavailable";

export interface OperationApprovalVm {
  readonly id: string;
  readonly action: string;
  readonly agent: string;
  readonly fromComputer: string;
  readonly targetComputer: string;
  readonly state: OperationApprovalState;
  readonly decidedBy: string | null;
}

export interface ComposerAttachmentVm {
  readonly id: string;
  /** What its thumbnail shows; null until the file is read, or for an image from an older message. */
  readonly preview: string | null;
  /** The quoted path a message names it by; null while it uploads. */
  readonly reference: string | null;
}

export interface ChatContextVm {
  readonly folderName: string;
  readonly folderPath: string;
  readonly branch: string | null;
}

export interface ChatRowVm {
  readonly id: string;
  readonly kind: string;
  readonly role: string;
  readonly title: string;
  readonly what: string;
  readonly text: string;
  readonly output: string;
  readonly file: string | null;
  readonly diffPatch: string | null;
  readonly diffAdded: number;
  readonly diffRemoved: number;
  readonly toolKind: string | null;
  readonly status: string;
  readonly streaming: boolean;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
  readonly failedCount: number;
  readonly groupedTools: readonly ChatToolCallRowVm[];
  readonly planTasks: readonly PlanTaskVm[];
  readonly timestamp?: string | null;
  readonly workedDuration?: string | null;
  readonly queued?: boolean;
  readonly noticeKind?: string | null;
  readonly changedFiles?: readonly ChangedFileVm[];
  readonly attachments?: readonly string[];
  readonly imageLabels?: readonly string[];
  readonly subagentName?: string | null;
  readonly subagentTask?: string | null;
  readonly subagentMeta?: string | null;
  readonly subagentResult?: string | null;
}

export interface PermissionOptionVm {
  readonly label: string;
  readonly description: string | null;
  readonly keys: readonly string[];
}

export interface PermissionPromptVm {
  readonly entryId: string;
  readonly source: string;
  readonly header: string | null;
  readonly question: string;
  readonly command: string | null;
  readonly diffPatch: string | null;
  readonly options: readonly PermissionOptionVm[];
  readonly escapeKey: string | null;
  readonly multiple: boolean;
  readonly settled: boolean;
  readonly settledLabel: string | null;
  readonly waitedLabel?: string | null;
}

export interface AgentConfigChoiceVm {
  readonly value: string;
  readonly name: string;
  readonly description: string | null;
  readonly danger: boolean;
}

export interface AgentConfigMoreVm {
  readonly name: string;
  readonly command: string;
}

export interface AgentConfigOptionVm {
  readonly id: string;
  readonly name: string;
  readonly category: string | null;
  readonly value: string;
  readonly label: string | null;
  readonly note: string | null;
  readonly more: AgentConfigMoreVm | null;
  readonly choices: readonly AgentConfigChoiceVm[];
}

export interface SlashCommandVm {
  readonly name: string;
  readonly description: string;
  readonly terminal: boolean;
  readonly hint: string | null;
}

export interface ConversationStatsVm {
  readonly totalEvents: number;
  readonly snapshotsPublished: number;
  readonly rowCount: number;
  readonly hasCodeBlock: boolean;
  readonly hasDiff: boolean;
  readonly hasPermission: boolean;
}

export interface ConversationSnapshotVm {
  readonly version: number;
  readonly status: string;
  readonly conversationId: string;
  readonly terminalLabel: string;
  readonly agentName: string;
  /** The agent whose limits can be read; null until it is known. */
  readonly limitsAgent?: LimitsAgent | null;
  /** Whether the agent drafts the user's next message (decision 0127). */
  readonly suggestsNextMessage?: boolean;
  readonly rows: readonly ChatRowVm[];
  readonly activePermission: PermissionPromptVm | null;
  readonly activePlan: readonly PlanTaskVm[];
  readonly configOptions: readonly AgentConfigOptionVm[];
  readonly commands: readonly SlashCommandVm[];
  readonly composerState: string;
  readonly draftConflict: string | null;
  readonly unavailableReason: string | null;
  readonly unavailableMessage: string | null;
  readonly needsTerminalReason: string | null;
  readonly needsTerminalMessage: string | null;
  readonly lastError: string | null;
  readonly streaming: boolean;
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly reopenCount: number;
  readonly stats: ConversationStatsVm;
  readonly changedFiles?: readonly ChangedFileVm[];
  readonly backgroundItems?: readonly BackgroundWorkVm[];
  readonly liveActivity?: LiveActivityVm | null;
  readonly queuedMessages?: readonly QueuedMessageVm[];
  readonly activeApproval?: OperationApprovalVm | null;
  readonly context?: ChatContextVm | null;
  readonly fileCandidates?: readonly string[];
  readonly skills?: readonly SlashCommandVm[];
}
