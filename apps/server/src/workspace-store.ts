import { RPCHandler as FetchRPCHandler } from "@orpc/server/fetch";
import { HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler as WebSocketRPCHandler } from "@orpc/server/websocket";
import type { CollabRevisionDetail, CollabRevisionSummary } from "@sigo/collab/schema";
import type { CollabAttachmentRefStore, CollabRevisionStore } from "@sigo/collab/server";
import { markMentionSummary } from "@sigo/comments/server";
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
  readWorkspacePurge,
  WorkspaceStoreError,
  workspaceSyncRouter,
  type WorkspaceContentModule,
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
import { workspaceFileArchive } from "./workspace-files.ts";
import {
  WorkspaceStoreWithBodies,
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
import { applyVerifiedRoster, assertVerifiedRoster } from "./workspace-store-roster.ts";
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

export class WorkspaceStore extends WorkspaceStoreWithBodies {
  protected readonly kernel: WorkspaceStoreKernel;
  protected readonly store: SqliteStore;
  private readonly sockets: SyncSocketTransport<SocketAttachment>;
  private readonly revisions: CollabRevisionStore;
  protected readonly attachmentRefs: CollabAttachmentRefStore;
  private readonly wsRpcHandler: WebSocketRPCHandler<WorkspaceSyncRpcContext>;
  private readonly httpRpcHandler: FetchRPCHandler<WorkspaceSyncRpcContext>;
  private permanentlyDeleted = false;
  private migratedInInstance = false;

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
    const owner = () => this.kernel.getWorkspaceId();
    const archive = workspaceFileArchive(env);
    this.revisions = createCollabRevisionStore(store, env.CLOUD_STORAGE, archive, owner);
    this.attachmentRefs = createCollabAttachmentRefStore(store, env.CLOUD_STORAGE, archive, owner);
    this.kernel = createWorkspaceStoreKernel({
      ctx,
      store,
      sockets: this.sockets,
      modules: this.contentModules(env),
      verifyOutgoing: env.SIGO_VERIFY_SYNC_CONTRACT === "1",
      now: () => this.now(),
      resetPurgedState: () => {
        this.migratedInInstance = false;
      },
    });
    this.wsRpcHandler = new WebSocketRPCHandler(workspaceSyncRouter, {
      plugins: [new HibernationPlugin()],
    });
    this.httpRpcHandler = new FetchRPCHandler(workspaceSyncRouter);
  }

  protected async hasPermanentPurge(id: string): Promise<boolean> {
    return Boolean(await readWorkspacePurge(openDatabase(this.env.DB), id));
  }

  /** Ensures SQLite migrations run once inside `blockConcurrencyWhile` before any read or write. */
  private async ensureMigrated(forPurge = false): Promise<void> {
    if (!forPurge && this.permanentlyDeleted) throw new Error("Workspace permanently deleted");
    if (this.migratedInInstance) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      const id = this.ctx.id.name;
      if (!forPurge && (this.permanentlyDeleted || (id && (await this.hasPermanentPurge(id)))))
        throw new Error("Workspace permanently deleted");
      if (this.migratedInInstance) return;
      await this.kernel.migrateAndSyncAlarms();
      // Migration can leave R2 cleanup work even when no new edit ever arrives.
      if (this.env.COLLAB_ROOM) await ensureRevisionSweep(this.kernel, this.revisions, this.now());
      this.migratedInInstance = true;
    });
  }

  protected async verifiedRoster(id: string): Promise<WorkspaceRosterSnapshot> {
    if (this.ctx.id.name !== id) throw new Error("Wrong Workspace identity");
    const proof = await this.env.WORKSPACE_GRANTS.getByName(id).roster(id);
    if (!proof) throw new WorkspaceStoreError("NOT_FOUND", "Workspace grants unavailable.");
    return proof;
  }

  /** Verify even on a warm socket. An equal version alone cannot attest a restored roster. */
  protected async ensureReady(workspaceId: string, expectedRosterVersion?: number): Promise<void> {
    const current = await this.verifiedRoster(workspaceId);
    await this.ensureMigrated();
    if (current.rosterVersion > this.kernel.getRosterVersion())
      await this.syncRosterFromD1(workspaceId);
    assertVerifiedRoster(this.kernel, this.store, current, expectedRosterVersion);
  }

  async refreshMentionSummary(workspaceId: string, accountId: string) {
    await this.ensureReady(workspaceId);
    await this.kernel.writeSystemContent((ctx) => {
      if (this.kernel.getMemberRole(accountId)) markMentionSummary(ctx, accountId);
    });
  }

  async initWorkspace(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.pushRoster(snapshot);
  }

  async pushRoster(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    if (
      this.ctx.id.name !== snapshot.workspaceId ||
      (await this.hasPermanentPurge(snapshot.workspaceId))
    )
      throw new Error("Workspace roster no longer valid");
    const current = await this.verifiedRoster(snapshot.workspaceId);
    await this.ensureMigrated();
    await applyVerifiedRoster(this.kernel, this.env.DB, current, snapshot);
  }

  async notifyWorkspaceDeleted(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.pushRoster(snapshot);
  }

  async notifyWorkspaceRestored(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.pushRoster(snapshot);
  }

  async notifyWorkspacePurged(): Promise<void> {
    const id = this.ctx.id.name;
    if (
      !id ||
      !(await this.hasPermanentPurge(id)) ||
      !(await this.env.WORKSPACE_GRANTS.getByName(id).confirmedPurge(id))
    )
      throw new Error("Missing permanent Workspace purge decision");
    this.permanentlyDeleted = true;
    await this.exclusiveExplainerStorage(async () => {
      if (!this.env.CLOUD_STORAGE || !this.env.EXPLAINER_CONTENT || !this.env.COLLAB_ROOM)
        throw new Error("Workspace cleanup storage unavailable");
      await this.ensureMigrated(true);
      await this.kernel.purgeWorkspace(id);
    });
  }

  async syncRosterFromD1(workspaceId: string): Promise<boolean> {
    await this.ensureMigrated();
    return applyVerifiedRoster(this.kernel, this.env.DB, await this.verifiedRoster(workspaceId));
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
    try {
      await this.ensureReady(attachment.workspaceId);
    } catch {
      ws.close(1013, "grants_unavailable");
      return;
    }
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
    const workspaceId = this.kernel.getWorkspaceId();
    if (workspaceId && this.kernel.isDeleted()) await this.syncRosterFromD1(workspaceId);
    await this.exclusiveExplainerStorage(() => this.kernel.onAlarm());
  }
}
