import { createAccountService, readAccountServiceConfig } from "@sigo/accounts/server";
import {
  BaseCollabRoom,
  type CollabAdmissionResult,
  type CollabBodySettledPayload,
  type CollabRoomIdentity,
} from "@sigo/collab/room";
import {
  COLLAB_ROOM_PROTOCOL,
  collabRevisionDetailSchema,
  type CollabRevisionDetail,
  type CollabRevisionInput,
  type CollabRevisionSummary,
} from "@sigo/collab/schema";

import {
  bearerAuthRequest,
  isAllowedAccountSyncOrigin,
  readWebSocketCredential,
} from "./account-sync-auth.ts";
import { openDatabase } from "./database.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

// Per-rich-text-body SQLite-backed Durable Object (ADR-0060).
// Lives in `sigo-server` (never `sigo-relay`). Named `<workspaceId>/task-description:<taskId>` and reached on the
// API origin at `/v1/workspaces/:id/rooms/:roomId`. All Yjs / `y-partyserver` operations live inside `@sigo/collab`.

export interface CollabRoomBindings extends Cloudflare.Env {
  DB: D1Database;
  WORKSPACE_STORE: DurableObjectNamespace<WorkspaceStore>;
  BETTER_AUTH_SECRET?: string;
  SIGO_SERVICE_ORIGIN?: string;
  SIGO_WEB_ORIGIN?: string;
  SIGO_RELAY_ORIGIN?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  APPLE_CLIENT_ID?: string;
  APPLE_APP_BUNDLE_IDENTIFIER?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
}

export class CollabRoom extends BaseCollabRoom<CollabRoomBindings> {
  protected override async authenticateRequest(request: Request): Promise<string | null> {
    const config = readAccountServiceConfig(this.roomEnv);
    if (!config) return null;

    if (!isAllowedAccountSyncOrigin(config.webOrigin, request.headers.get("Origin"))) {
      return null;
    }

    const token = readWebSocketCredential(request, COLLAB_ROOM_PROTOCOL);
    if (!token) return null;

    const accounts = createAccountService(openDatabase(this.roomEnv.DB), config);
    return (await accounts.authenticate(bearerAuthRequest(token)))?.accountId ?? null;
  }

  protected override async admitMember(
    identity: CollabRoomIdentity,
    accountId: string,
  ): Promise<CollabAdmissionResult> {
    return this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).getCollabAdmission(
      identity.workspaceId,
      accountId,
      identity.entityType,
      identity.entityId,
      identity.bodyKind,
    );
  }

  protected override readDescriptionConversionBatch(
    identity: CollabRoomIdentity,
    operationId: string,
  ) {
    return this.roomEnv.WORKSPACE_STORE.getByName(
      identity.workspaceId,
    ).getTaskDescriptionConversion(identity.workspaceId, identity.entityId, operationId);
  }

  protected override reserveDescriptionConversionWrite(
    identity: CollabRoomIdentity,
    accountId: string,
    operationId: string,
  ) {
    return this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).reserveTaskDescriptionWrite(
      identity.workspaceId,
      {
        accountId,
        taskId: identity.entityId,
        operationId,
      },
    );
  }

  protected override undoDescriptionConversionBatch(
    identity: CollabRoomIdentity,
    input: { readonly operationId: string; readonly actorId: string },
  ) {
    return this.roomEnv.WORKSPACE_STORE.getByName(
      identity.workspaceId,
    ).undoTaskDescriptionConversion(identity.workspaceId, identity.entityId, input);
  }

  async editTaskDescription(
    input: Parameters<WorkspaceStore["commitTaskEdit"]>[1],
    edit: { mutationId: string; accountId: string; markdown: string; expected: string },
  ) {
    const identity = this.resolveIdentity();
    if (!identity) return { kind: "unavailable" as const };
    return this.withTaskEdit(edit, async () => {
      const result = await this.roomEnv.WORKSPACE_STORE.getByName(
        identity.workspaceId,
      ).commitTaskEdit(identity.workspaceId, input);
      return "output" in result
        ? { output: result.output }
        : { code: result.code, message: result.message, data: result.data };
    });
  }

  protected override hasTaskEditReceipt(
    identity: CollabRoomIdentity,
    mutationId: string,
    accountId: string,
  ) {
    return this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).hasTaskEditReceipt(
      identity.workspaceId,
      mutationId,
      accountId,
    );
  }

  protected override async reserveBodyWrite(
    identity: CollabRoomIdentity,
    accountId: string,
  ): Promise<boolean> {
    const admission = await this.roomEnv.WORKSPACE_STORE.getByName(
      identity.workspaceId,
    ).reserveTaskDescriptionWrite(identity.workspaceId, {
      accountId,
      taskId: identity.entityId,
    });
    return admission === "allowed";
  }

  protected override async getSeedMarkdown(identity: CollabRoomIdentity): Promise<string | null> {
    const seed = await this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).getCollabSeed(
      identity,
    );
    return seed?.seedMarkdown ?? null;
  }

  protected override async getSeedTitle(identity: CollabRoomIdentity): Promise<string | null> {
    const seed = await this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).getCollabSeed(
      identity,
    );
    return seed?.seedTitle ?? null;
  }

  protected override async registerRoomWithWorkspace(
    identity: CollabRoomIdentity,
    generation?: number,
  ): Promise<void> {
    await this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).registerRoom({
      roomId: identity.roomId,
      entityType: identity.entityType,
      entityId: identity.entityId,
      ...(generation !== undefined && { generation }),
    });
  }

  protected override async setRoomOpenState(
    identity: CollabRoomIdentity,
    open: boolean,
  ): Promise<void> {
    await this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).setRoomOpen(
      identity.roomId,
      open,
    );
  }

  protected override async setRoomGeneration(
    identity: CollabRoomIdentity,
    generation: number,
  ): Promise<void> {
    await this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).setRoomGeneration(
      identity.roomId,
      generation,
    );
  }

  protected override async writeMarkdownSnapshot(
    identity: CollabRoomIdentity,
    markdown: string,
    settled?: CollabBodySettledPayload,
  ): Promise<void> {
    await this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).applyBodyMarkdownSnapshot(
      identity.workspaceId,
      {
        entityType: identity.entityType,
        entityId: identity.entityId,
        bodyKind: identity.bodyKind,
        markdown,
        ...(settled?.title !== undefined && { title: settled.title }),
        ...(settled?.plainText !== undefined && { plainText: settled.plainText }),
        ...(settled?.blockCount !== undefined && { blockCount: settled.blockCount }),
        ...(settled?.wordCount !== undefined && { wordCount: settled.wordCount }),
        ...(settled?.lastEditedBy !== undefined && { lastEditedBy: settled.lastEditedBy }),
        ...(settled?.lastEditedAt !== undefined && { lastEditedAt: settled.lastEditedAt }),
        ...(settled?.attachmentIds !== undefined && { attachmentIds: [...settled.attachmentIds] }),
        ...(settled?.mentions !== undefined && {
          mentions: settled.mentions.map((mention) => ({
            targetKind: mention.targetKind,
            targetId: mention.targetId,
            excerpt: mention.excerpt,
          })),
        }),
      },
    );
  }

  protected override async recordRevision(
    identity: CollabRoomIdentity,
    input: CollabRevisionInput,
  ): Promise<CollabRevisionSummary | null> {
    const revision = await this.roomEnv.WORKSPACE_STORE.getByName(
      identity.workspaceId,
    ).recordCollabRevision(identity.workspaceId, {
      roomId: identity.roomId,
      entityType: identity.entityType,
      entityId: identity.entityId,
      ...input,
      editorAccountIds: [...input.editorAccountIds],
      editorNames: { ...input.editorNames },
    });
    if (revision) this.notifyRevisionsChanged();
    return revision;
  }

  private notifyRevisionsChanged() {
    for (const connection of this.getConnections()) {
      if (connection.readyState === 1)
        this.sendWireMessage(connection, { type: "revisions_changed" });
    }
  }

  async nameRevision(
    revisionId: string | null,
    name: string | null,
  ): Promise<CollabRevisionSummary | null> {
    await this.__unsafe_ensureInitialized();
    const identity = this.resolveIdentity();
    if (!identity) return null;
    return this.snapshots.nameRevision(revisionId === null, async () => {
      if (this.purged) return null;
      const revision = await this.roomEnv.WORKSPACE_STORE.getByName(
        identity.workspaceId,
      ).nameCollabRevision(identity.workspaceId, { roomId: identity.roomId, revisionId, name });
      if (revision) this.notifyRevisionsChanged();
      return revision;
    });
  }

  protected override async readRevision(
    identity: CollabRoomIdentity,
    revisionId: string,
  ): Promise<CollabRevisionDetail | null> {
    const result: unknown = await this.roomEnv.WORKSPACE_STORE.getByName(
      identity.workspaceId,
    ).getCollabRevision(identity.workspaceId, revisionId, identity.roomId);
    return collabRevisionDetailSchema.nullable().parse(result);
  }
}
