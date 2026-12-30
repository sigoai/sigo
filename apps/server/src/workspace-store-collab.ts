import { fenced } from "@sigo/collab/room";
import type { CollabAdmissionResult, CollabRoomIdentity } from "@sigo/collab/room";
import {
  COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS,
  extractWorkspaceAttachmentIds,
  formatCollabRoomObjectName,
  formatTaskDescriptionRoomId,
  redactExplainerMentionMarkdown,
  type CollabRevisionInput,
  type CollabRevisionSummary,
  type DescriptionConversionWriteAdmission,
} from "@sigo/collab/schema";
import type { CollabAttachmentRefStore, CollabRevisionStore } from "@sigo/collab/server";
import {
  readDocumentCommentAnchors,
  updateDocumentCommentAnchors,
  type DocumentAnchorChange,
} from "@sigo/documents/server";
import type { SqliteStore } from "@sigo/sqlite-store";
import {
  CREATE_MANY_TASKS_MUTATION,
  UPDATE_TASK_MUTATION,
  taskWriteAttributionSchema,
  updateTaskInputSchema,
} from "@sigo/tasks/contract";
import { readTaskDescriptionConversion } from "@sigo/tasks/server";
import { workspaceMutateOutputSchema, type WorkspaceMutateOutput } from "@sigo/workspaces/contract";
import {
  WorkspaceStoreError,
  type WorkspaceEntityBodySnapshotInput,
  type WorkspaceStoreKernel,
  type WorkspaceRoomRecord,
} from "@sigo/workspaces/server";

import type { CollabRoom } from "./collab-room.ts";
import {
  COLLAB_ATTACHMENT_SWEEP_ALARM_OWNER,
  REVISION_SWEEP,
  REVISION_SWEEP_INTERVAL_MS,
} from "./collab-rooms-module.ts";
import { hasWriter } from "./workspace-admission.ts";
import { eraseRetired } from "./workspace-branch-erasure.ts";
import { isBaseline } from "./workspace-grant-state.ts";
import type { RebuildPoint, ReadPage } from "./workspace-rebuild-tables.ts";
import { rebuildStore } from "./workspace-rebuild.ts";
import type { WorkspaceRoute } from "./workspace-recovery.ts";
import { scrubStore } from "./workspace-redaction.ts";
import { pinStore, readSlice, type CaptureRequest } from "./workspace-store-capture.ts";
import { WorkspaceStoreWithExplainers } from "./workspace-store-explainers.ts";
import { applyVerifiedRoster, assertVerifiedRoster } from "./workspace-store-roster.ts";
import type { TaskNumbers } from "./workspace-store-task-numbers.ts";

// Collab admission, body-settled snapshot + attachment sync, attachment upload registration,
// and revision recording helpers for `WorkspaceStore` (ADR-0060, ADR-0069).

export abstract class WorkspaceStoreWithBodies extends WorkspaceStoreWithExplainers {
  hasWriter(ticket: string) {
    return hasWriter(this.ctx, ticket);
  }

  protected abstract readonly numbers: TaskNumbers;
  protected abstract readonly attachmentRefs: CollabAttachmentRefStore;
  protected abstract now(): number;
  protected abstract ensureMigrated(): Promise<void>;

  protected migratedInInstance = false;
  protected rebuilding = false;
  async scrubAccounts(id: string) {
    const binding = this.ctx.id.name;
    if (!binding || this.rebuilding) throw new Error("Workspace cleanup pending");
    const cut = await this.env.WORKSPACE_GRANTS.getByName(id).backupCut(id);
    if (!cut?.bindings.includes(binding)) throw new Error("Unknown Workspace branch");
    scrubStore(this.ctx.storage, cut.actors);
  }
  async disposeRetired() {
    if (this.rebuilding) throw new Error("Import pending");
    await eraseRetired(this.ctx, this.env.WORKSPACE_GRANTS);
    this.kernel.resetAfterErasure();
    this.migratedInInstance = false;
  }
  async rebuildCandidate(frozen: WorkspaceRoute, point: RebuildPoint, read: ReadPage) {
    if (this.rebuilding) throw new Error("Candidate import busy");
    this.rebuilding = true;
    try {
      this.kernel.ensureMigrated();
      return await rebuildStore(this.ctx, this.env, this.store, frozen, point, read);
    } finally {
      this.rebuilding = false;
    }
  }

  // A new Workspace has no store roster before its first fenced push. An
  // existing or damaged store must never be initialized through this path.
  async prepareInitialBaseline(id: string) {
    if (this.ctx.id.name !== id || (await this.ctx.storage.get("sealed-operation")))
      throw new Error("Wrong baseline binding");
    const evidence = await this.env.WORKSPACE_GRANTS.getByName(id).evidence(id);
    if (evidence?.sequence !== 2 || evidence.phase !== "commit") return;
    if (evidence.operation !== "create" && !isBaseline(evidence.operation)) return;
    const current = await this.env.WORKSPACE_GRANTS.getByName(id).roster(id);
    if (!current) throw new Error("Unverified baseline roster");
    await this.ensureMigrated();
    if (isBaseline(evidence.operation)) {
      // An imported store may have issued numbers before the grant journal existed.
      assertVerifiedRoster(this.kernel, this.store, current);
      if (this.numbers.taskNumber() > 0) await this.numbers.reserveTasks();
    } else if (this.kernel.getRosterVersion() === 0) {
      await applyVerifiedRoster(this.kernel, this.env.DB, current);
    }
  }

  async pinRecoverySlice(request: CaptureRequest, workspaceId: string, rosterVersion: number) {
    await this.ensureMigrated();
    if (
      this.kernel.getWorkspaceId() !== workspaceId ||
      this.kernel.getRosterVersion() !== rosterVersion
    )
      throw new Error("Workspace capture identity changed");
    return pinStore(this.ctx.storage, request, this.kernel.listRooms());
  }

  readRecoverySlice(pointId: string, name: string, offset: number) {
    return readSlice(this.ctx.storage, "ws", pointId, name, offset);
  }

  @fenced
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

  @fenced
  async setRoomOpen(roomId: string, open: boolean): Promise<void> {
    await this.ensureMigrated();
    this.kernel.setRoomOpen(roomId, open);
  }

  @fenced
  async setRoomGeneration(roomId: string, generation: number): Promise<void> {
    await this.ensureMigrated();
    this.kernel.setRoomGeneration(roomId, generation);
  }

  @fenced
  async unregisterRoom(roomId: string): Promise<void> {
    await this.ensureMigrated();
    this.kernel.unregisterRoom(roomId);
  }

  @fenced
  async listRooms(filter?: {
    readonly entityType?: string;
    readonly entityId?: string;
    readonly openOnly?: boolean;
  }): Promise<WorkspaceRoomRecord[]> {
    await this.ensureMigrated();
    return this.kernel.listRooms(filter);
  }

  @fenced
  async getTaskDescriptionConversion(workspaceId: string, taskId: string, operationId: string) {
    await this.ensureReady(workspaceId);
    return readTaskDescriptionConversion(this.store, taskId, operationId);
  }

  @fenced
  async undoTaskDescriptionConversion(
    workspaceId: string,
    taskId: string,
    input: { readonly operationId: string; readonly actorId: string },
  ) {
    await this.ensureReady(workspaceId);
    return undoCollabDescriptionConversion(this.store, this.kernel, taskId, input);
  }

  @fenced
  async reserveTaskDescriptionWrite(workspaceId: string, input: TaskDescriptionWrite) {
    await this.ensureReady(workspaceId);
    return reserveCollabTaskDescriptionWrite(this.store, this.kernel, input);
  }

  /** Registers a newly uploaded Workspace attachment in `collab_attachment_refs` and ensures the weekly sweep alarm is armed. */
  @fenced
  async registerCollabAttachment(
    _workspaceId: string,
    input: { readonly attachmentId: string; readonly r2Key: string; readonly uploadedAt?: number },
    put: () => Promise<void>,
  ): Promise<void> {
    await this.ensureMigrated();
    const uploadedAt = input.uploadedAt ?? this.now();
    this.attachmentRefs.registerUpload({ ...input, uploadedAt });
    await this.kernel.ensureAlarmScheduled(
      COLLAB_ATTACHMENT_SWEEP_ALARM_OWNER,
      uploadedAt + COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS,
    );
    await put();
  }

  /** Evaluates member role and entity body state for `CollabRoom` self-admission (ADR-0060). */
  @fenced
  async getCollabAdmission(
    workspaceId: string,
    accountId: string,
    entityType: string,
    entityId: string,
    bodyKind: string,
  ): Promise<CollabAdmissionResult> {
    await this.ensureReady(workspaceId);
    const member = this.kernel.getMemberInfo(accountId);
    if (!member) return { allowed: false, reason: "not_member" };
    const bodyState = this.kernel.getEntityBodyState(entityType, entityId, bodyKind);
    if (!bodyState.exists || bodyState.deleted) {
      return { allowed: false, reason: bodyState.deleted ? "entity_deleted" : "entity_not_found" };
    }
    return {
      allowed: true,
      role: member.role,
      displayName: member.name,
      seedMarkdown: bodyState.seedMarkdown,
      ...(bodyState.seedTitle !== undefined && { seedTitle: bodyState.seedTitle }),
    };
  }

  /** Reads the optional seed for a cold CollabRoom wake. */
  @fenced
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
  @fenced
  async applyBodyMarkdownSnapshot(
    workspaceId: string,
    input: WorkspaceEntityBodySnapshotInput & { readonly entityType: string },
  ) {
    await this.ensureReady(workspaceId);
    const applied = await this.kernel.applyEntityBodySnapshot(input);
    const attachmentIds =
      input.attachmentIds ?? extractWorkspaceAttachmentIds(input.markdown, workspaceId);
    this.attachmentRefs.syncEntityAttachmentRefs({
      entityType: input.entityType,
      entityId: input.entityId,
      attachmentIds,
      now: this.now(),
    });
    const anchors =
      applied && input.entityType === "document"
        ? readDocumentCommentAnchors(this.store, input.entityId).items
        : [];
    return { applied, anchors };
  }

  @fenced
  async getDocumentCommentAnchors(workspaceId: string, documentId: string) {
    await this.ensureReady(workspaceId);
    return readDocumentCommentAnchors(this.store, documentId).items;
  }

  @fenced
  async writeDocumentCommentAnchors(
    workspaceId: string,
    documentId: string,
    changes: DocumentAnchorChange[],
  ): Promise<void> {
    await this.ensureReady(workspaceId);
    await this.kernel.writeSystemContent((ctx) =>
      updateDocumentCommentAnchors(ctx, documentId, changes),
    );
  }
}

export interface NameRevisionInput {
  readonly roomId: string;
  readonly revisionId: string | null;
  readonly name: string | null;
}

export interface RecordCollabRevisionInput extends CollabRevisionInput {
  readonly roomId: string;
  readonly entityType: string;
  readonly entityId: string;
}

export async function ensureRevisionSweep(
  kernel: WorkspaceStoreKernel,
  revisions: CollabRevisionStore,
  now: number,
): Promise<void> {
  if (revisions.hasRevisionWork())
    await kernel.ensureAlarmScheduled(REVISION_SWEEP, now + REVISION_SWEEP_INTERVAL_MS);
}

export async function recordCollabRevisionWithMemberNames(
  kernel: WorkspaceStoreKernel,
  revisions: CollabRevisionStore,
  workspaceId: string,
  input: RecordCollabRevisionInput,
  now: number,
): Promise<CollabRevisionSummary | null> {
  const editorNames: Record<string, string> = { ...input.editorNames };
  for (const accountId of input.editorAccountIds) {
    if (editorNames[accountId]?.trim()) continue;
    const memberName = kernel.getMemberInfo(accountId)?.name?.trim();
    if (memberName) {
      editorNames[accountId] = memberName;
    }
  }
  try {
    return await revisions.recordRevision({
      ...input,
      workspaceId,
      editorNames,
      now,
    });
  } finally {
    await ensureRevisionSweep(kernel, revisions, now);
  }
}

export interface TaskDescriptionWrite {
  readonly taskId: string;
  readonly accountId: string;
  readonly operationId?: string;
}

export function reserveCollabTaskDescriptionWrite(
  store: SqliteStore,
  kernel: WorkspaceStoreKernel,
  { taskId, accountId, operationId }: TaskDescriptionWrite,
): DescriptionConversionWriteAdmission {
  return store.transaction((tx) => {
    if (operationId) {
      const batch = readTaskDescriptionConversion(tx, taskId, operationId);
      if (!batch?.tasksLive || batch.undone) return "source_conflict";
    }
    return kernel.reserveEntityBodyWrite(accountId, "task", taskId, "description")
      ? "allowed"
      : "read_only";
  });
}

export async function undoCollabDescriptionConversion(
  store: SqliteStore,
  kernel: WorkspaceStoreKernel,
  taskId: string,
  input: { readonly operationId: string; readonly actorId: string },
) {
  const batch = readTaskDescriptionConversion(store, taskId, input.operationId);
  if (!batch || batch.actorId !== input.actorId) {
    return { kind: "rejected" as const, message: "This creation batch is no longer available." };
  }
  if (batch.undone) return { kind: "undone" as const };
  try {
    await kernel.executeMutation({
      accountId: input.actorId,
      mutationId: `room:description-conversion-undo:${input.operationId}`,
      type: CREATE_MANY_TASKS_MUTATION,
      payload: { undoOperationId: input.operationId },
      internal: true,
    });
    return { kind: "undone" as const };
  } catch (error) {
    if (!(error instanceof WorkspaceStoreError) || error.code === "STORE_UNAVAILABLE") throw error;
    return { kind: "rejected" as const, message: error.message };
  }
}

export async function executeCollabTaskMutation(
  kernel: WorkspaceStoreKernel,
  rooms: DurableObjectNamespace<CollabRoom> | undefined,
  input: Parameters<WorkspaceStoreKernel["executeMutation"]>[0],
  bindingId?: string,
): Promise<WorkspaceMutateOutput> {
  if (input.type !== UPDATE_TASK_MUTATION) return kernel.executeMutation(input);
  const parsed = updateTaskInputSchema
    .extend(taskWriteAttributionSchema.shape)
    .safeParse(input.payload);
  if (
    !parsed.success ||
    parsed.data.descriptionMarkdown === undefined ||
    parsed.data.expectedDescriptionMarkdown === undefined ||
    kernel.hasMutationReceipt(input.mutationId, input.accountId, input.type)
  ) {
    return kernel.executeMutation(input);
  }
  const role = kernel.getMemberRole(input.accountId);
  if (role === "guest")
    throw new WorkspaceStoreError("GUEST_READ_ONLY", "Guests have read-only access.");
  if (!role) throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
  const workspaceId = kernel.getWorkspaceId();
  if (!workspaceId || !rooms)
    throw new WorkspaceStoreError("STORE_UNAVAILABLE", "Task descriptions cannot sync yet.");
  const room = rooms.getByName(
    formatCollabRoomObjectName(
      bindingId ?? workspaceId,
      formatTaskDescriptionRoomId(parsed.data.id),
    ),
  );
  const edit = await room.editTaskDescription(input, {
    mutationId: input.mutationId,
    accountId: input.accountId,
    markdown: redactExplainerMentionMarkdown(parsed.data.descriptionMarkdown),
    expected: parsed.data.expectedDescriptionMarkdown,
  });
  if (edit.kind === "conflict")
    throw new WorkspaceStoreError(
      "CONFLICT",
      "The description changed. Read the Task again before editing.",
    );
  if (edit.kind === "too_large")
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "The description exceeds the collaboration size limit.",
    );
  if (edit.kind !== "committed")
    throw new WorkspaceStoreError("STORE_UNAVAILABLE", "Task descriptions cannot sync yet.");
  if (edit.result.code !== undefined) {
    throw new WorkspaceStoreError(
      edit.result.code,
      edit.result.message,
      edit.result.data && JSON.parse(edit.result.data),
    );
  }
  return workspaceMutateOutputSchema.parse(JSON.parse(edit.result.output));
}
