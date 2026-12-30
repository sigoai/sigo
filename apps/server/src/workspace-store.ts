import { RPCHandler as FetchRPCHandler } from "@orpc/server/fetch";
import { HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler as WebSocketRPCHandler } from "@orpc/server/websocket";
import { fenced } from "@sigo/collab/room";
import type { CollabRevisionDetail, CollabRevisionSummary } from "@sigo/collab/schema";
import type { CollabAttachmentRefStore, CollabRevisionStore } from "@sigo/collab/server";
import { markMentionSummary } from "@sigo/comments/server";
import { openDurableObjectSqliteStore, type SqliteStore } from "@sigo/sqlite-store";
import {
  CREATE_TASK_MUTATION,
  CREATE_MANY_TASKS_MUTATION,
  UPDATE_TASK_MUTATION,
} from "@sigo/tasks/contract";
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
import { withObjectAdmission, workspaceIdOf } from "./workspace-admission.ts";
import { workspaceFileArchive } from "./workspace-files.ts";
import {
  WorkspaceStoreWithBodies,
  executeCollabTaskMutation,
  recordCollabRevisionWithMemberNames,
  ensureRevisionSweep,
  type NameRevisionInput,
  type RecordCollabRevisionInput,
} from "./workspace-store-collab.ts";
import {
  installCandidateRoster,
  verifiedCandidate,
  applyVerifiedRoster,
  assertVerifiedRoster,
} from "./workspace-store-roster.ts";
import { TaskNumbers } from "./workspace-store-task-numbers.ts";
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
import { MEMBERSHIP_ALARM } from "./workspace-store-membership-alerts.ts";
import { workspaceSyncAdapter } from "./workspace-sync-steps.ts";

// Per-Workspace SQLite-backed Durable Object (ADR-0059).
// Lives in `sigo-server` (never `sigo-relay`). Single writer, change log (`seq`), `mutationId` idempotency store,
// member roster mirror, and hibernating WebSocket broadcast hub for one Workspace.

export class WorkspaceStore extends WorkspaceStoreWithBodies {
  override readonly admitWork = <T>(run: () => Promise<T>): Promise<T> => {
    return withObjectAdmission(this.ctx, this.env.WORKSPACE_GRANTS, async (route) => {
      this.recoveryGeneration = route.recoveryGeneration;
      return run();
    });
  };
  private readonly numbers: TaskNumbers;
  private recoveryGeneration = 1;
  async installRecoveryRoster(
    operationId: string,
    digest: string,
    snapshot: WorkspaceRosterSnapshot,
  ) {
    if (
      !(await verifiedCandidate(this.ctx, operationId, digest, snapshot.workspaceId)) ||
      (await this.hasPermanentPurge(snapshot.workspaceId))
    )
      throw new Error("Unverified candidate");
    await this.ensureMigrated();
    await installCandidateRoster(this.kernel, this.store, this.env.DB, snapshot);
  }
  async sealForRecovery(operationId: string) {
    await this.ctx.storage.put("sealed-operation", operationId);
    for (const socket of this.ctx.getWebSockets()) socket.close(1013, "workspace_recovering");
    return {
      taskNumber: this.numbers.taskNumber(),
      rooms: this.store.all("SELECT room_id FROM ws_rooms").map((row) => String(row["room_id"])),
    };
  }

  protected readonly kernel: WorkspaceStoreKernel;
  protected readonly store: SqliteStore;
  private readonly sockets: SyncSocketTransport<SocketAttachment>;
  private readonly revisions: CollabRevisionStore;
  protected readonly attachmentRefs: CollabAttachmentRefStore;
  private readonly wsRpcHandler: WebSocketRPCHandler<WorkspaceSyncRpcContext>;
  private readonly httpRpcHandler: FetchRPCHandler<WorkspaceSyncRpcContext>;
  private permanentlyDeleted = false;

  protected contentModules(env: WorkspaceStoreBindings): readonly WorkspaceContentModule[] {
    return defaultWorkspaceContentModules(env, this.ctx.id.name);
  }

  protected now(): number {
    return Date.now();
  }

  constructor(ctx: DurableObjectState, env: WorkspaceStoreBindings) {
    super(ctx, env);
    const store = openDurableObjectSqliteStore(adaptSyncStorage(ctx.storage));
    this.store = store;
    this.numbers = new TaskNumbers(ctx, env.WORKSPACE_GRANTS, store);
    this.sockets = new SyncSocketTransport(ctx, parseAttachment);
    const owner = () => this.kernel.getWorkspaceId();
    const archive = workspaceFileArchive(env);
    this.revisions = createCollabRevisionStore(store, env.CLOUD_STORAGE, archive, owner);
    this.attachmentRefs = createCollabAttachmentRefStore(store, env.CLOUD_STORAGE, archive, owner);
    this.kernel = createWorkspaceStoreKernel({
      ctx,
      store,
      sockets: this.sockets,
      recoveryGeneration: () => this.recoveryGeneration,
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
  protected override async ensureMigrated(forPurge = false): Promise<void> {
    if (!forPurge && this.permanentlyDeleted) throw new Error("Workspace permanently deleted");
    if (this.migratedInInstance) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      const id = workspaceIdOf(this.ctx.id.name ?? "");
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
    if (workspaceIdOf(this.ctx.id.name ?? "") !== id) throw new Error("Wrong Workspace identity");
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

  @fenced
  async wakeMembershipAlerts(workspaceId: string): Promise<void> {
    await this.ensureReady(workspaceId);
    await this.kernel.writeSystemContent(
      (ctx) => {
        ctx.scheduleAlarm(MEMBERSHIP_ALARM, ctx.now);
      },
      { allowDeleted: true },
    );
  }

  @fenced
  async refreshMentionSummary(workspaceId: string, accountId: string) {
    await this.ensureReady(workspaceId);
    await this.kernel.writeSystemContent((ctx) => {
      if (this.kernel.getMemberRole(accountId)) markMentionSummary(ctx, accountId);
    });
  }

  @fenced
  async initWorkspace(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.pushRoster(snapshot);
  }

  @fenced
  async pushRoster(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    if (
      workspaceIdOf(this.ctx.id.name ?? "") !== snapshot.workspaceId ||
      (await this.hasPermanentPurge(snapshot.workspaceId))
    )
      throw new Error("Workspace roster no longer valid");
    const current = await this.verifiedRoster(snapshot.workspaceId);
    await this.ensureMigrated();
    await applyVerifiedRoster(this.kernel, this.env.DB, current, snapshot);
  }

  @fenced
  async notifyWorkspaceDeleted(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.pushRoster(snapshot);
  }

  @fenced
  async notifyWorkspaceRestored(snapshot: WorkspaceRosterSnapshot): Promise<void> {
    await this.pushRoster(snapshot);
  }

  async notifyWorkspacePurged(): Promise<void> {
    const id = workspaceIdOf(this.ctx.id.name ?? "");
    if (
      !id ||
      !(await this.hasPermanentPurge(id)) ||
      !(await this.env.WORKSPACE_GRANTS.getByName(id).confirmedPurge(id))
    )
      throw new Error("Missing permanent Workspace purge decision");
    if (this.rebuilding) throw new Error("Workspace import cleanup pending");
    this.permanentlyDeleted = true;
    await this.exclusiveExplainerStorage(async () => {
      if (!this.env.CLOUD_STORAGE || !this.env.EXPLAINER_CONTENT || !this.env.COLLAB_ROOM)
        throw new Error("Workspace cleanup storage unavailable");
      await this.ensureMigrated(true);
      await this.kernel.purgeWorkspace(id);
    });
  }

  @fenced
  async syncRosterFromD1(workspaceId: string): Promise<boolean> {
    await this.ensureMigrated();
    return applyVerifiedRoster(this.kernel, this.env.DB, await this.verifiedRoster(workspaceId));
  }

  /** Runs an on-demand module query (e.g. `tasks.resolveByNumber`) in-process from `sigo-server`, returning JSON. */
  @fenced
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

  @fenced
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

  /** Persists a closed Document revision in `collab_revisions` (offloading oversized bodies to R2). */
  @fenced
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

  @fenced
  async nameCollabRevision(workspaceId: string, input: NameRevisionInput) {
    await this.ensureReady(workspaceId);
    return this.revisions.nameRevision(input.roomId, input.revisionId, input.name);
  }

  /** Lists Document revisions for a room (newest first). */
  @fenced
  async listCollabRevisions(workspaceId: string, roomId: string, before?: number) {
    await this.ensureReady(workspaceId);
    return this.revisions.listRevisions(roomId, before);
  }

  /** Reads a single Document revision (including R2-stored bodies). */
  @fenced
  async getCollabRevision(
    workspaceId: string,
    revisionId: string,
    roomId: string,
  ): Promise<CollabRevisionDetail | null> {
    await this.ensureReady(workspaceId);
    return this.revisions.getRevision(revisionId, roomId);
  }

  @fenced
  async hasTaskEditReceipt(
    workspaceId: string,
    mutationId: string,
    accountId: string,
  ): Promise<boolean> {
    await this.ensureReady(workspaceId);
    return this.kernel.hasMutationReceipt(mutationId, accountId, UPDATE_TASK_MUTATION);
  }

  @fenced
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

  private readonly executeMutation: WorkspaceStoreKernel["executeMutation"] = async (input) => {
    if (input.type === CREATE_TASK_MUTATION || input.type === CREATE_MANY_TASKS_MUTATION)
      await this.numbers.reserveTasks();
    return executeCollabTaskMutation(this.kernel, this.env.COLLAB_ROOM, input, this.ctx.id.name);
  };

  @fenced
  override async fetch(request: Request): Promise<Response> {
    const admitted = readStoreRequest(request.headers);
    if (!admitted) return new Response(null, { status: 404 });
    const { workspaceId, accountId, contractVersion, expectedRosterVersion } = admitted;
    await this.ensureReady(workspaceId, expectedRosterVersion);

    const role = this.kernel.getMemberRole(accountId);
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (!role) return new Response(null, { status: 404 });
      return this.sockets.open(request, workspaceSyncProtocol(contractVersion), {
        recoveryGeneration: this.recoveryGeneration,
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
        recoveryGeneration: contractVersion >= 6 ? this.recoveryGeneration : undefined,
      },
    });
    return result.matched ? result.response : new Response(null, { status: 404 });
  }

  @fenced
  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = parseAttachment(ws);
    if (!attachment || (attachment.recoveryGeneration ?? 1) !== this.recoveryGeneration) {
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
        recoveryGeneration: attachment.contractVersion >= 6 ? this.recoveryGeneration : undefined,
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

  @fenced
  override async alarm(): Promise<void> {
    await this.ensureMigrated();
    const workspaceId = this.kernel.getWorkspaceId();
    if (workspaceId && this.kernel.isDeleted()) await this.syncRosterFromD1(workspaceId);
    await this.exclusiveExplainerStorage(() => this.kernel.onAlarm());
  }
}
