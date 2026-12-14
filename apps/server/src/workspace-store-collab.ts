import type { CollabAdmissionResult } from "@sigo/collab/room";
import {
  COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS,
  extractWorkspaceAttachmentIds,
  type CollabRevisionSummary,
} from "@sigo/collab/schema";
import type { CollabAttachmentRefStore, CollabRevisionStore } from "@sigo/collab/server";
import type {
  WorkspaceEntityBodySnapshotInput,
  WorkspaceStoreKernel,
} from "@sigo/workspaces/server";

import { COLLAB_ATTACHMENT_SWEEP_ALARM_OWNER } from "./collab-rooms-module.ts";

// Collab admission, body-settled snapshot + attachment sync, attachment upload registration,
// and revision recording helpers for `WorkspaceStore` (ADR-0060, ADR-0069).

export function evaluateCollabAdmission(
  kernel: WorkspaceStoreKernel,
  accountId: string,
  entityType: string,
  entityId: string,
  bodyKind: string,
): CollabAdmissionResult {
  const member = kernel.getMemberInfo(accountId);
  if (!member) return { allowed: false, reason: "not_member" };
  const bodyState = kernel.getEntityBodyState(entityType, entityId, bodyKind);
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

export async function applyCollabBodySnapshot(
  kernel: WorkspaceStoreKernel,
  attachmentRefs: CollabAttachmentRefStore,
  workspaceId: string,
  input: WorkspaceEntityBodySnapshotInput & { readonly entityType: string },
  now: number,
): Promise<boolean> {
  const applied = await kernel.applyEntityBodySnapshot(input);
  const attachmentIds =
    input.attachmentIds ?? extractWorkspaceAttachmentIds(input.markdown, workspaceId);
  attachmentRefs.syncEntityAttachmentRefs({
    entityType: input.entityType,
    entityId: input.entityId,
    attachmentIds,
    now,
  });
  return applied;
}

export async function registerCollabAttachmentUpload(
  kernel: WorkspaceStoreKernel,
  attachmentRefs: CollabAttachmentRefStore,
  input: { readonly attachmentId: string; readonly r2Key: string; readonly uploadedAt: number },
): Promise<void> {
  attachmentRefs.registerUpload(input);
  await kernel.ensureAlarmScheduled(
    COLLAB_ATTACHMENT_SWEEP_ALARM_OWNER,
    input.uploadedAt + COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS,
  );
}

export function recordCollabRevisionWithMemberNames(
  kernel: WorkspaceStoreKernel,
  revisions: CollabRevisionStore,
  workspaceId: string,
  input: {
    readonly roomId: string;
    readonly entityType: string;
    readonly entityId: string;
    readonly markdown: string;
    readonly editorAccountIds: readonly string[];
    readonly editorNames?: Readonly<Record<string, string>> | undefined;
  },
  now: number,
): Promise<CollabRevisionSummary> {
  const editorNames: Record<string, string> = { ...input.editorNames };
  for (const accountId of input.editorAccountIds) {
    if (editorNames[accountId]?.trim()) continue;
    const memberName = kernel.getMemberInfo(accountId)?.name?.trim();
    if (memberName) {
      editorNames[accountId] = memberName;
    }
  }
  return revisions.recordRevision({
    workspaceId,
    roomId: input.roomId,
    entityType: input.entityType,
    entityId: input.entityId,
    markdown: input.markdown,
    editorAccountIds: input.editorAccountIds,
    ...(Object.keys(editorNames).length > 0 && { editorNames }),
    now,
  });
}
