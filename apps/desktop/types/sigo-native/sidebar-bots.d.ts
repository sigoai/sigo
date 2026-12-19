/**
 * Sidebar Bots and Explainers summary slice types (read-only native projection).
 *
 * Ownership: `SIGO-1106` (Bots section, Explainers entry, and auth-aware Footer).
 * Extended in `SIGO-1106` when `SigoProjection.sidebarBots()` is wired.
 */
export interface SidebarBotItemSliceVm {
  readonly botId: string;
  readonly name: string;
  readonly avatarTone: string;
  readonly unread: boolean;
  readonly paused: boolean;
  readonly offlineQueueCount: number;
  readonly offlineComputerName: string | null;
  readonly quotaExhausted: boolean;
  readonly lastActivityLabel: string;
}

export interface SidebarBotsSliceVm {
  readonly signedIn: boolean;
  readonly activeBots: readonly SidebarBotItemSliceVm[];
  readonly pausedBots: readonly SidebarBotItemSliceVm[];
  readonly hasExplainerUnread: boolean;
  readonly explainerEntryVisible: boolean;
}
