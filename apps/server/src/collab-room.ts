import { createAccountService, readAccountServiceConfig } from "@sigo/accounts/server";
import {
  BaseCollabRoom,
  type CollabAdmissionResult,
  type CollabBodySettledPayload,
  type CollabRoomIdentity,
} from "@sigo/collab/room";
import {
  COLLAB_ROOM_PROTOCOL,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
} from "@sigo/collab/schema";

import {
  authenticateAccountSyncToken,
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
    return (await authenticateAccountSyncToken(accounts, token)) ?? null;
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

  protected override async getSeedMarkdown(identity: CollabRoomIdentity): Promise<string | null> {
    return this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).getCollabSeedMarkdown(
      identity.workspaceId,
      identity.entityType,
      identity.entityId,
      identity.bodyKind,
    );
  }

  protected override async getSeedTitle(identity: CollabRoomIdentity): Promise<string | null> {
    return this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).getCollabSeedTitle(
      identity.workspaceId,
      identity.entityType,
      identity.entityId,
      identity.bodyKind,
    );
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
    input: {
      readonly markdown: string;
      readonly editorAccountIds: readonly string[];
      readonly editorNames?: Readonly<Record<string, string>> | undefined;
    },
  ): Promise<CollabRevisionSummary> {
    return this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).recordCollabRevision(
      identity.workspaceId,
      {
        roomId: identity.roomId,
        entityType: identity.entityType,
        entityId: identity.entityId,
        markdown: input.markdown,
        editorAccountIds: [...input.editorAccountIds],
        ...(input.editorNames !== undefined && { editorNames: { ...input.editorNames } }),
      },
    );
  }

  protected override async readRevision(
    identity: CollabRoomIdentity,
    revisionId: string,
  ): Promise<CollabRevisionDetail | null> {
    return this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).getCollabRevision(
      identity.workspaceId,
      revisionId,
      identity.roomId,
    );
  }
}
