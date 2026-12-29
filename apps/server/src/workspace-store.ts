import { RPCHandler as FetchRPCHandler } from "@orpc/server/fetch";
import { HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler as WebSocketRPCHandler } from "@orpc/server/websocket";
import { readAccountProfiles } from "@sigo/accounts/server";
import type { CollabAdmissionResult, CollabRoomIdentity } from "@sigo/collab/room";
import type { CollabRevisionDetail, CollabRevisionSummary } from "@sigo/collab/schema";
import type { CollabAttachmentRefStore, CollabRevisionStore } from "@sigo/collab/server";
import { openDurableObjectSqliteStore, type SqliteStore } from "@sigo/sqlite-store";
import { UPDATE_TASK_MUTATION } from "@sigo/tasks/contract";
import { readTaskDescriptionConversion } from "@sigo/tasks/server";
import {
  workspaceSyncProtocol,
  workspaceSyncRpcBasePath,
  type WorkspaceRole,
  type WorkspaceSyncErrorCode,
} from "@sigo/workspaces/contract";
import {
  buildInitialSyncEvents,
  readWorkspaceRosterSnapshot,
  WorkspaceStoreError,
  workspaceSyncRouter,
  type WorkspaceContentModule,
  type WorkspaceEntityBodySnapshotInput,
  type WorkspaceRoomRecord,
  type WorkspaceRosterSnapshot,
  type WorkspaceStoreKernel,
  type WorkspaceSyncRpcContext,
} from "@sigo/workspaces/server";

import {
  createCollabAttachmentRefStore,
  createCollabRevisionStore,
} from "./collab-rooms-module.ts";
import { openDatabase } from "./database.ts";
import { SyncSocketTransport } from "./sync-socket-transport.ts";
import { adaptSyncStorage } from "./sync-store-durable-object.ts";
import {
  applyCollabBodySnapshot,
  evaluateCollabAdmission,
  executeCollabTaskMutation,
  recordCollabRevisionWithMemberNames,
  ensureRevisionSweep,
  registerCollabAttachmentUpload,
  reserveCollabTaskDescriptionWrite,
  undoCollabDescriptionConversion,
  type NameRevisionInput,
  type RecordCollabRevisionInput,
  type TaskDescriptionWrite,
} from "./workspace-store-collab.ts";
import { WorkspaceStoreWithExplainers } from "./workspace-store-explainers.ts";
import {
  createWorkspaceStoreKernel,
  defaultWorkspaceContentModules,
  parseAttachment,
  readStoreRequest,
  type SocketAttachment,
  type WorkspaceStoreBindings,
} from "./workspace-store-wiring.ts";

export {
  createWorkspaceStorePort,
  WORKSPACE_STORE_HEADER_ACCOUNT_ID,
  WORKSPACE_STORE_HEADER_CONTRACT_VERSION,
  WORKSPACE_STORE_HEADER_ROSTER_VERSION,
  WORKSPACE_STORE_HEADER_WORKSPACE_ID,
  type WorkspaceStoreBindings,
} from "./workspace-store-wiring.ts";
import { workspaceSyncAdapter } from "./workspace-sync-steps.ts";

// Per-Workspace SQLite-backed Durable Object (ADR-0059).
// Lives in `sigo-server` (never `sigo-relay`). Single writer, change log (`seq`), `mutationId` idempotency store,
// member roster mirror, and hibernating WebSocket broadcast hub for one Workspace.

export class WorkspaceStore extends WorkspaceStoreWithExplainers {
  protected readonly kernel: WorkspaceStoreKernel;
  protected readonly store: SqliteStore;
  private readonly sockets: SyncSocketTransport<SocketAttachment>;
  private readonly revisions: CollabRevisionStore;
  private readonly attachmentRefs: CollabAttachmentRefStore;
  private readonly wsRpcHandler: WebSocketRPCHandler<WorkspaceSyncRpcContext>;
  private readonly httpRpcHandler: FetchRPCHandler<WorkspaceSyncRpcContext>;
  private migratedInInstance = false;
  private syncedD1InInstance = false;

  protected contentModules(env: WorkspaceStoreBindings): readonly WorkspaceContentModule[] {
    return defaultWorkspaceContentModules(env);
  }

  protected now(): number {
    return Date.now();
  }

  constructor(ctx: DurableObjectState, env: WorkspaceStoreBindings) {
    super(ctx, env);
    const store = openDurableObjectSqliteStore(adaptSyncStorage(ctx.storage));
    this.store = store;
    this.sockets = new SyncSocketTransport(ctx, parseAttachment);
    this.revisions = createCollabRevisionStore(store, env.CLOUD_STORAGE);
    this.attachmentRefs = createCollabAttachmentRefStore(store, env.CLOUD_STORAGE);
    this.kernel = createWorkspaceStoreKernel({
      ctx,
      store,
      sockets: this.sockets,
      modules: this.contentModules(env),
      verifyOutgoing: env.SIGO_VERIFY_SYNC_CONTRACT === "1",
      now: () => this.now(),
      resetPurgedState: () => {
        this.migratedInInstance = false;
        this.syncedD1InInstance = false;
      },
    });
    this.wsRpcHandler = new WebSocketRPCHandler(workspaceSyncRouter, {
      plugins: [new HibernationPlugin()],
    });
    this.httpRpcHandler = new FetchRPCHandler(workspaceSyncRouter);
  }

  /** Ensures SQLite migrations run once inside `blockConcurrencyWhile` before any read or write. */
  private async ensureMigrated(): Promise<void> {
    if (this.migratedInInstance) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.migratedInInstance) return;
      await this.kernel.migrateAndSyncAlarms();
      // Migration can leave R2 cleanup work even when no new edit ever arrives.
      if (this.env.COLLAB_ROOM) await ensureRevisionSweep(this.kernel, this.revisions, this.now());
      this.migratedInInstance = true;
    });
  }

  /**
   * Ensures migrations have run and reconciles the local roster against D1 when waking cold
   * or when the caller reports a newer `expectedRosterVersion`.
   */
  protected async ensureReady(workspaceId: string, expectedRosterVersion?: number): Promise<void> {
    await this.ensureMigrated();
    const localVersion = this.kernel.getRosterVersion();
    const needsSync =
      !this.syncedD1InInstance ||
      localVersion === 0 ||
      (expectedRosterVersion !== undefined && expectedRosterVersion > localVersion);

    if (needsSync) await this.syncRosterFromD1(workspaceId);
  }

  async initWorkspace(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.applyRosterSnapshot(snapshot, { init: true });
    this.syncedD1InInstance = true;
  }

  async pushRoster(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.applyRosterSnapshot(snapshot);
    this.syncedD1InInstance = true;
  }

  async notifyWorkspaceDeleted(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.applyRosterSnapshot(snapshot);
    this.syncedD1InInstance = true;
  }

  async notifyWorkspaceRestored(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.ensureMigrated();
    await this.kernel.applyRosterSnapshot(snapshot);
    this.syncedD1InInstance = true;
  }

  async notifyWorkspacePurged(): Promise<void> {
    await this.ensureMigrated();
    await this.exclusiveExplainerStorage(() => this.kernel.purgeWorkspace());
  }

  async syncRosterFromD1(workspaceId: string): Promise<boolean> {
    await this.ensureMigrated();
    const localVersion = this.kernel.getRosterVersion();
    const db = openDatabase(this.env.DB);
    const snapshot = await readWorkspaceRosterSnapshot(db, workspaceId, (ids) =>
      readAccountProfiles(db, ids),
    );
    this.syncedD1InInstance = true;
    if (!snapshot) return false;
    return this.kernel.applyRosterSnapshot(snapshot, { init: localVersion === 0 });
  }

  /** Runs an on-demand module query (e.g. `tasks.resolveByNumber`) in-process from `sigo-server`, returning JSON. */
  async queryJson(input: {
    readonly workspaceId: string;
    readonly accountId: string;
    readonly type: string;
    readonly payloadJson: string;
    readonly expectedRosterVersion?: number | undefined;
  }): Promise<string> {
    await this.ensureReady(input.workspaceId, input.expectedRosterVersion);
    try {
      const result = await this.kernel.query({
        accountId: input.accountId,
        type: input.type,
        payload: JSON.parse(input.payloadJson) as unknown,
      });
      return JSON.stringify(result ?? null);
    } catch (error) {
      // Preserve a missing or inaccessible candidate across the Durable Object RPC boundary.
      if (error instanceof WorkspaceStoreError && error.code === "NOT_FOUND") return "null";
      throw error;
    }
  }

  async getMemberState(
    workspaceId: string,
    accountId: string,
    expectedRosterVersion?: number,
  ): Promise<{ readonly role: WorkspaceRole; readonly workspaceKey: string } | null> {
    await this.ensureReady(workspaceId, expectedRosterVersion);
    const role = this.kernel.getMemberRole(accountId);
    if (!role) return null;
    return { role, workspaceKey: this.kernel.getWorkspaceKey() };
  }

  async registerRoom(input: {
    readonly roomId: string;
    readonly entityType: string;
    readonly entityId: string;
    readonly isOpen?: boolean | undefined;
    readonly generation?: number | undefined;
  }): Promise<void> {
    await this.ensureMigrated();
    this.kernel.registerRoom(input);
  }

  async setRoomOpen(roomId: string, open: boolean): Promise<void> {
    await this.ensureMigrated();
    this.kernel.setRoomOpen(roomId, open);
  }

  async setRoomGeneration(roomId: string, generation: number): Promise<void> {
    await this.ensureMigrated();
    this.kernel.setRoomGeneration(roomId, generation);
  }

  async unregisterRoom(roomId: string): Promise<void> {
    await this.ensureMigrated();
    this.kernel.unregisterRoom(roomId);
  }

  async listRooms(filter?: {
    readonly entityType?: string;
    readonly entityId?: string;
    readonly openOnly?: boolean;
  }): Promise<WorkspaceRoomRecord[]> {
    await this.ensureMigrated();
    return this.kernel.listRooms(filter);
  }

  /** Evaluates member role and entity body state for `CollabRoom` self-admission (ADR-0060). */
  async getCollabAdmission(
    workspaceId: string,
    accountId: string,
    entityType: string,
    entityId: string,
    bodyKind: string,
  ): Promise<CollabAdmissionResult> {
    await this.ensureReady(workspaceId);
    return evaluateCollabAdmission(this.kernel, accountId, entityType, entityId, bodyKind);
  }

  async getTaskDescriptionConversion(workspaceId: string, taskId: string, operationId: string) {
    await this.ensureReady(workspaceId);
    return readTaskDescriptionConversion(this.store, taskId, operationId);
  }

  async undoTaskDescriptionConversion(
    workspaceId: string,
    taskId: string,
    input: { readonly operationId: string; readonly actorId: string },
  ) {
    await this.ensureReady(workspaceId);
    return undoCollabDescriptionConversion(this.store, this.kernel, taskId, input);
  }

  async reserveTaskDescriptionWrite(workspaceId: string, input: TaskDescriptionWrite) {
    await this.ensureReady(workspaceId);
    return reserveCollabTaskDescriptionWrite(this.store, this.kernel, input);
  }

  /** Reads the optional seed for a cold CollabRoom wake. */
  async getCollabSeed(identity: CollabRoomIdentity) {
    await this.ensureReady(identity.workspaceId);
    const state = this.kernel.getEntityBodyState(
      identity.entityType,
      identity.entityId,
      identity.bodyKind,
    );
    return state.exists && !state.deleted ? state : null;
  }

  /** Writes a derived markdown snapshot from `CollabRoom` back to the owning content module and broadcasts it. */
  async applyBodyMarkdownSnapshot(
    workspaceId: string,
    input: WorkspaceEntityBodySnapshotInput & { readonly entityType: string },
  ): Promise<boolean> {
    await this.ensureReady(workspaceId);
    return applyCollabBodySnapshot(
      this.kernel,
      this.attachmentRefs,
      workspaceId,
      input,
      this.now(),
    );
  }

  /** Registers a newly uploaded Workspace attachment in `collab_attachment_refs` and ensures the weekly sweep alarm is armed. */
  async registerCollabAttachment(
    _workspaceId: string,
    input: { readonly attachmentId: string; readonly r2Key: string; readonly uploadedAt?: number },
  ): Promise<void> {
    await this.ensureMigrated();
    await registerCollabAttachmentUpload(this.kernel, this.attachmentRefs, {
      attachmentId: input.attachmentId,
      r2Key: input.r2Key,
      uploadedAt: input.uploadedAt ?? this.now(),
    });
  }

  /** Persists a closed Document revision in `collab_revisions` (offloading oversized bodies to R2). */
  async recordCollabRevision(
    workspaceId: string,
    input: RecordCollabRevisionInput,
  ): Promise<CollabRevisionSummary | null> {
    await this.ensureReady(workspaceId);
    return recordCollabRevisionWithMemberNames(
      this.kernel,
      this.revisions,
      workspaceId,
      input,
      this.now(),
    );
  }

  async nameCollabRevision(workspaceId: string, input: NameRevisionInput) {
    await this.ensureReady(workspaceId);
    return this.revisions.nameRevision(input.roomId, input.revisionId, input.name);
  }

  /** Lists Document revisions for a room (newest first). */
  async listCollabRevisions(workspaceId: string, roomId: string, before?: number) {
    await this.ensureReady(workspaceId);
    return this.revisions.listRevisions(roomId, before);
  }

  /** Reads a single Document revision (including R2-stored bodies). */
  async getCollabRevision(
    workspaceId: string,
    revisionId: string,
    roomId: string,
  ): Promise<CollabRevisionDetail | null> {
    await this.ensureReady(workspaceId);
    return this.revisions.getRevision(revisionId, roomId);
  }

  async hasTaskEditReceipt(
    workspaceId: string,
    mutationId: string,
    accountId: string,
  ): Promise<boolean> {
    await this.ensureReady(workspaceId);
    return this.kernel.hasMutationReceipt(mutationId, accountId, UPDATE_TASK_MUTATION);
  }

  async commitTaskEdit(
    workspaceId: string,
    input: Parameters<WorkspaceStoreKernel["executeMutation"]>[0],
  ): Promise<
    | { output: string }
    | { code: WorkspaceSyncErrorCode; message: string; data?: string | undefined }
  > {
    await this.ensureReady(workspaceId);
    try {
      return { output: JSON.stringify(await this.kernel.executeMutation(input)) };
    } catch (error) {
      if (!(error instanceof WorkspaceStoreError)) throw error;
      return { code: error.code, message: error.message, data: JSON.stringify(error.data) };
    }
  }

  private readonly executeMutation: WorkspaceStoreKernel["executeMutation"] = (input) =>
    executeCollabTaskMutation(this.kernel, this.env.COLLAB_ROOM, input);

  override async fetch(request: Request): Promise<Response> {
    const admitted = readStoreRequest(request.headers);
    if (!admitted) return new Response(null, { status: 404 });
    const { workspaceId, accountId, contractVersion, expectedRosterVersion } = admitted;
    await this.ensureReady(workspaceId, expectedRosterVersion);

    const role = this.kernel.getMemberRole(accountId);
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (!role) return new Response(null, { status: 404 });
      return this.sockets.open(request, workspaceSyncProtocol(contractVersion), {
        socketId: crypto.randomUUID(),
        workspaceId,
        accountId,
        role,
        contractVersion,
        syncStreamId: null,
      });
    }

    const prefix = workspaceSyncRpcBasePath(workspaceId);
    const result = await this.httpRpcHandler.handle(request, {
      prefix,
      context: {
        kernel: this.kernel,
        executeMutation: this.executeMutation,
        accountId,
        adapter: workspaceSyncAdapter(contractVersion),
      },
    });
    return result.matched ? result.response : new Response(null, { status: 404 });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = parseAttachment(ws);
    if (!attachment) {
      ws.close(1008, "invalid_session");
      return;
    }
    await this.ensureReady(attachment.workspaceId);
    const currentRole = this.kernel.getMemberRole(attachment.accountId);
    if (!currentRole) {
      ws.close(4403, "member_removed");
      return;
    }
    if (currentRole !== attachment.role) {
      ws.serializeAttachment({ ...attachment, role: currentRole });
    }
    await this.wsRpcHandler.message(ws, message, {
      context: {
        kernel: this.kernel,
        executeMutation: this.executeMutation,
        accountId: attachment.accountId,
        adapter: workspaceSyncAdapter(attachment.contractVersion),
        socketId: attachment.socketId,
        onSyncStreamOpened: (streamId, initial) => {
          this.sockets.subscribe(ws, streamId, attachment, buildInitialSyncEvents(initial));
        },
      },
    });
  }

  override webSocketClose(ws: WebSocket): void {
    this.wsRpcHandler.close(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.wsRpcHandler.close(ws);
  }

  override async alarm(): Promise<void> {
    await this.ensureMigrated();
    await this.exclusiveExplainerStorage(() => this.kernel.onAlarm());
  }
}
