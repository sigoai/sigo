import type { NamespaceMigrationSet, SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import type { SyncEntityRedaction, SyncStore, SyncStoredChange } from "@sigo/sync-store";

import type { WorkspaceRole } from "../contract.ts";
import type {
  WorkspaceMutationMinimumRole,
  WorkspaceSyncContractPart,
} from "../contract/sync-contract-part.ts";
import type {
  WorkspaceChangeOp,
  WorkspaceChangeRecord,
  WorkspaceSnapshotCollection,
  WorkspaceSyncErrorCode,
} from "../sync-contract.ts";

// Public kernel vocabulary: content-module contracts, mutation and hook contexts, room registry,
// alarm scheduler, and the runtime surface the split collaborator modules operate on.

export class WorkspaceStoreError extends Error {
  readonly code: WorkspaceSyncErrorCode;
  readonly data?: unknown;

  constructor(code: WorkspaceSyncErrorCode, message: string, data?: unknown) {
    super(message);
    this.name = "WorkspaceStoreError";
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export interface WorkspaceChangeInput {
  readonly collection: string;
  readonly op: WorkspaceChangeOp;
  readonly entityId: string;
  readonly payload: unknown;
  /** The one member who may read this change; absent for every member (ADR-0113). */
  readonly audienceAccountId?: string | undefined;
  /** No other member ever had the entity, so they are not told its collection and id either. */
  readonly neverShared?: true | undefined;
}

export interface WorkspaceEntityLifecycleEvent {
  readonly kind: "entity_deleted" | "entity_restored" | "entity_purged";
  readonly workspaceId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly actorAccountId: string | null;
  readonly now: number;
}

export interface WorkspaceRoomRecord {
  readonly roomId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly isOpen: boolean;
  readonly generation: number;
  readonly createdAt: number;
}

export interface WorkspaceRoomRegistry {
  register(input: {
    readonly roomId: string;
    readonly entityType: string;
    readonly entityId: string;
    readonly isOpen?: boolean | undefined;
    readonly generation?: number | undefined;
  }): void;
  setOpen(roomId: string, open: boolean): void;
  setGeneration(roomId: string, generation: number): void;
  unregister(roomId: string): void;
  list(filter?: {
    readonly entityType?: string;
    readonly entityId?: string;
    readonly openOnly?: boolean;
  }): WorkspaceRoomRecord[];
}

export interface WorkspaceAlarmScheduler {
  setAlarm(atMs: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  getAlarm(): Promise<number | null>;
}

export interface WorkspaceRosterMemberInfo {
  readonly accountId: string;
  readonly role: WorkspaceRole;
  readonly name: string | null;
}

/** An entity whose Markdown lives in its own module, and what it says now: nothing once it is gone. */
export interface WorkspaceReferencingText {
  readonly entityType: string;
  readonly entityId: string;
  readonly markdown: string;
}

export interface WorkspaceMutationContext {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly actorAccountId: string;
  readonly actorRole: WorkspaceRole;
  readonly actorName: string | null;
  readonly mutationId: string;
  readonly internal: boolean;
  readonly contractVersion: number;
  readonly now: number;
  readonly tx: SqliteExecutor;
  clearOutcomeReferences(outcomeId: string): void;
  /** Checks whether the identifier still has post-commit purge work pending. */
  hasPendingEntityPurge(entityType: string, entityId: string): boolean;
  /** Reads an active Workspace member from the mirrored roster inside the current transaction. */
  getMember(accountId: string): WorkspaceRosterMemberInfo | null;
  /** Allocates the next monotonic integer for `name` inside the current transaction (never reused). */
  nextCounter(name: string): number;
  /** Appends a change log row, bumps `seq`, and queues it for post-commit broadcast. */
  emitChange(change: WorkspaceChangeInput): WorkspaceChangeRecord;
  /**
   * Removes every retained version of an entity from the change log and the mutation receipts, for
   * content that must not reach anybody again. Call it before emitting what is left of the entity.
   */
  redactEntityHistory(redaction: SyncEntityRedaction): void;
  /** Records what a text refers to, such as uploads, in the owning modules inside this transaction. */
  syncTextReferences(text: WorkspaceReferencingText): void;
  /** Queues an entity lifecycle hook to fire after the current SQLite transaction commits. */
  emitLifecycleEvent(event: WorkspaceEntityLifecycleEvent): void;
  /** Schedules a named alarm persisted in `ws_alarms` (synced with DO alarm after commit). */
  scheduleAlarm(owner: string, atMs: number): void;
  /** Cancels a named alarm persisted in `ws_alarms`. */
  cancelAlarm(owner: string): void;
}

export type WorkspaceMutationHandler = (ctx: WorkspaceMutationContext, payload: unknown) => unknown;

/** A handler and the role that the sync contract of its module asks for. */
export interface RegisteredWorkspaceMutation {
  readonly minimumRole: WorkspaceMutationMinimumRole;
  readonly handler: WorkspaceMutationHandler;
}

export interface WorkspaceQueryContext {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly actorAccountId: string;
  readonly actorRole: WorkspaceRole;
  readonly now: number;
  readonly store: SqliteStore;
}

export type WorkspaceQueryHandler = (ctx: WorkspaceQueryContext, payload: unknown) => unknown;

export interface WorkspaceSystemTxContext {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly now: number;
  readonly tx: SqliteExecutor;
  nextCounter(name: string): number;
  /** Clears Project associations through the owning modules inside this transaction. */
  clearProjectReferences(projectId: string): void;
  /** Records what a text refers to, such as uploads, in the owning modules inside this transaction. */
  syncTextReferences(text: WorkspaceReferencingText): void;
  redactEntityHistory(redaction: SyncEntityRedaction): void;
  /** Replaces retained mutation acknowledgements for a purged logical operation. */
  redactMutationResult(
    mutationType: string,
    operationId: string,
    result: unknown,
    exceptMutationId: string | null,
  ): void;
  emitChange(change: WorkspaceChangeInput): WorkspaceChangeRecord;
  emitLifecycleEvent(event: WorkspaceEntityLifecycleEvent): void;
  scheduleAlarm(owner: string, atMs: number): void;
  cancelAlarm(owner: string): void;
}

export interface WorkspaceHookContext {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly now: number;
  readonly store: SqliteStore;
  readonly rooms: WorkspaceRoomRegistry;
  /** Runs an atomic system write (for example clearing Task owner on member removal) and broadcasts emitted changes. */
  runSystemTransaction<T>(fn: (ctx: WorkspaceSystemTxContext) => T): Promise<T>;
  scheduleAlarm(owner: string, atMs: number): Promise<void>;
  cancelAlarm(owner: string): Promise<void>;
}

export interface WorkspaceLifecycleHooks {
  onWorkspaceInitialized?(ctx: WorkspaceHookContext): void | Promise<void>;
  onMemberJoined?(
    ctx: WorkspaceHookContext,
    event: { readonly accountId: string; readonly role: WorkspaceRole },
  ): void | Promise<void>;
  onMemberPaused?(
    ctx: WorkspaceHookContext,
    event: { readonly accountId: string },
  ): void | Promise<void>;
  onMemberRemoved?(
    ctx: WorkspaceHookContext,
    event: {
      readonly accountId: string;
      readonly previousRole: WorkspaceRole;
      readonly previousName: string | null;
    },
  ): void | Promise<void>;
  onMemberRoleChanged?(
    ctx: WorkspaceHookContext,
    event: {
      readonly accountId: string;
      readonly previousRole: WorkspaceRole;
      readonly nextRole: WorkspaceRole;
      readonly previousName: string | null;
    },
  ): void | Promise<void>;
  onEntityDeleted?(
    ctx: WorkspaceHookContext,
    event: {
      readonly entityType: string;
      readonly entityId: string;
      readonly actorAccountId: string | null;
    },
  ): void | Promise<void>;
  onEntityRestored?(
    ctx: WorkspaceHookContext,
    event: {
      readonly entityType: string;
      readonly entityId: string;
      readonly actorAccountId: string | null;
    },
  ): void | Promise<void>;
  onEntityPurged?(
    ctx: WorkspaceHookContext,
    event: { readonly entityType: string; readonly entityId: string },
  ): void | Promise<void>;
  onWorkspaceDeleted?(
    ctx: WorkspaceHookContext,
    event: { readonly deletedAt: number },
  ): void | Promise<void>;
  onWorkspaceRestored?(ctx: WorkspaceHookContext): void | Promise<void>;
  onWorkspacePurged?(ctx: WorkspaceHookContext): void | Promise<void>;
}

export interface WorkspaceEntityBodyState {
  readonly exists: boolean;
  readonly deleted: boolean;
  /**
   * Non-null only when the entity's body originated as markdown (Bot, API, import).
   * Client-created entities return `null` so `CollabRoom` never seeds from markdown.
   */
  readonly seedMarkdown: string | null;
  /**
   * Non-null when an entity's collaborative `title` fragment should be seeded once on first room load
   * (for example a Document created with an initial title via CLI or server mutation, ADR-0069).
   */
  readonly seedTitle?: string | null | undefined;
}

export interface WorkspaceEntityBodyMentionReference {
  readonly targetKind: "member" | "task" | "document" | "project" | "explainer";
  readonly targetId: string;
  readonly excerpt: string;
}

export interface WorkspaceEntityBodySnapshotInput {
  readonly entityId: string;
  readonly bodyKind: string;
  readonly markdown: string;
  readonly title?: string | undefined;
  readonly plainText?: string | undefined;
  readonly blockCount?: number | undefined;
  readonly wordCount?: number | undefined;
  readonly lastEditedBy?: string | null | undefined;
  readonly lastEditedAt?: number | null | undefined;
  readonly attachmentIds?: readonly string[] | undefined;
  readonly mentions?: readonly WorkspaceEntityBodyMentionReference[] | undefined;
}

export interface WorkspaceEntityBodyAdapter {
  readonly entityType: string;
  getBodyState(tx: SqliteExecutor, entityId: string, bodyKind: string): WorkspaceEntityBodyState;
  reserveBodyWrite?(tx: SqliteExecutor, entityId: string, bodyKind: string): void;
  applyBodyMarkdownSnapshot(
    ctx: WorkspaceSystemTxContext,
    input: WorkspaceEntityBodySnapshotInput,
  ): void;
}

export type WorkspaceSnapshotReader = (
  tx: SqliteExecutor,
  workspaceKey: string,
  accountId: string,
) => readonly Pick<WorkspaceSnapshotCollection, "collection" | "items">[];

export interface WorkspaceContentModule {
  readonly name: string;
  /** Shapes of the rows and mutations this module syncs, shared with clients (ADR-0090). */
  readonly syncContract?: WorkspaceSyncContractPart | undefined;
  readonly migrations?: NamespaceMigrationSet | readonly NamespaceMigrationSet[] | undefined;
  /** Needs at least a Member; `minimumRole` in `syncContract` opens a mutation to Guests. */
  readonly mutations?: Readonly<Record<string, WorkspaceMutationHandler>> | undefined;
  /** Resolve external data before a synchronous SQLite write. Access is checked again in the transaction. */
  readonly prepareMutations?: Readonly<
    Record<string, (accountId: string, payload: unknown) => Promise<unknown>>
  >;
  /** The collections that the first view of a Workspace needs. */
  readonly readSnapshot?: WorkspaceSnapshotReader | undefined;
  /** Collections that may arrive after it, such as comments. They are sent last (ADR-0112). */
  readonly readDeferredSnapshot?: WorkspaceSnapshotReader | undefined;
  readonly queries?: Readonly<Record<string, WorkspaceQueryHandler>> | undefined;
  readonly bodyAdapters?: readonly WorkspaceEntityBodyAdapter[] | undefined;
  readonly onBodySettled?:
    | ((
        ctx: WorkspaceSystemTxContext,
        input: WorkspaceEntityBodySnapshotInput & { readonly entityType: string },
      ) => void)
    | undefined;
  readonly hooks?: WorkspaceLifecycleHooks | undefined;
  readonly onClearOutcomeReferences?: (ctx: WorkspaceMutationContext, outcomeId: string) => void;
  readonly onClearProjectReferences?:
    | ((ctx: WorkspaceSystemTxContext, projectId: string) => void)
    | undefined;
  /** Keeps what a text of another module refers to, in the transaction that writes the text. */
  readonly onSyncTextReferences?:
    | ((
        ctx: { readonly tx: SqliteExecutor; readonly workspaceId: string; readonly now: number },
        text: WorkspaceReferencingText,
      ) => void)
    | undefined;
  readonly onAlarm?:
    | ((ctx: WorkspaceHookContext, dueOwners: ReadonlySet<string>) => void | Promise<void>)
    | undefined;
}

export interface WorkspaceStoreKernelOptions {
  readonly recoveryGeneration?: (() => number) | undefined;
  readonly store: SqliteStore;
  readonly modules?: readonly WorkspaceContentModule[] | undefined;
  readonly now?: (() => number) | undefined;
  readonly alarmScheduler?: WorkspaceAlarmScheduler | undefined;
  /**
   * Validates every outgoing row against the modules' sync contracts and throws on a mismatch. On in
   * development and tests; off in production, where it would parse each snapshot twice.
   */
  readonly verifyOutgoing?: boolean | undefined;
  readonly changeLogRetentionMs?: number | undefined;
  readonly mutationRetentionMs?: number | undefined;
  readonly onCloseMemberSockets?:
    | ((accountId: string, reason: string) => void | Promise<void>)
    | undefined;
  readonly onCloseAllSockets?: ((reason: string) => void | Promise<void>) | undefined;
  /** Receives stored changes: pass each through `syncChangeFor` for the account of every socket. */
  readonly onBroadcastChanges?:
    | ((changes: readonly SyncStoredChange[], excludeSocketId?: string) => void)
    | undefined;
  readonly onBroadcastRosterUpdated?:
    | ((
        accountId: string,
        event: { readonly workspaceKey: string; readonly role: WorkspaceRole },
      ) => void)
    | undefined;
  readonly onPurgeStorage?: (() => Promise<void>) | undefined;
}

/**
 * State and callbacks the split kernel collaborators share. The kernel builds one instance in its
 * constructor; collaborators never reach into the kernel class itself.
 */
export interface WorkspaceStoreKernelRuntime {
  readonly store: SqliteStore;
  readonly modules: readonly WorkspaceContentModule[];
  readonly mutations: ReadonlyMap<string, RegisteredWorkspaceMutation>;
  readonly queryHandlers: ReadonlyMap<string, WorkspaceQueryHandler>;
  readonly now: () => number;
  readonly sync: SyncStore;
  readonly onCloseMemberSockets:
    | ((accountId: string, reason: string) => void | Promise<void>)
    | undefined;
  readonly onCloseAllSockets: ((reason: string) => void | Promise<void>) | undefined;
  readonly onBroadcastRosterUpdated:
    | ((
        accountId: string,
        event: { readonly workspaceKey: string; readonly role: WorkspaceRole },
      ) => void)
    | undefined;
  readonly onPurgeStorage: (() => Promise<void>) | undefined;
  readonly rooms: WorkspaceRoomRegistry;
  ensureMigrated(): void;
  createHookContext(now: number): WorkspaceHookContext;
  dispatchEntityLifecycleEvents(
    events: readonly WorkspaceEntityLifecycleEvent[],
    now: number,
  ): Promise<void>;
}
