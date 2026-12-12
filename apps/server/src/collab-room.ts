import {
  DESKTOP_WORKBENCH_ORIGIN,
  isAllowedWebOrigin,
  MOBILE_APP_ORIGIN,
} from "@sigo/accounts/contract";
import { createAccountService, readAccountServiceConfig } from "@sigo/accounts/server";
import {
  BaseCollabRoom,
  type CollabAdmissionResult,
  type CollabRoomIdentity,
} from "@sigo/collab/room";
import {
  COLLAB_ROOM_PROTOCOL,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
} from "@sigo/collab/schema";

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

const B64U_TOKEN_PREFIX = "b64u.";

function decodeWebSocketSubprotocolToken(raw: string): string | undefined {
  if (!raw.startsWith(B64U_TOKEN_PREFIX)) return raw;
  const encoded = raw.slice(B64U_TOKEN_PREFIX.length);
  if (encoded.length === 0 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return undefined;
  try {
    const padded =
      encoded.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (encoded.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return undefined;
  }
}

function readBearerToken(request: Request): string | undefined {
  const header = request.headers.get("Authorization");
  if (header) {
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    if (match?.[1]) return match[1];
  }
  const rawProtocol = request.headers.get("Sec-WebSocket-Protocol");
  if (!rawProtocol) return undefined;
  const protocols = rawProtocol.split(",").map((entry) => entry.trim());
  if (protocols.length === 2 && protocols[0] === COLLAB_ROOM_PROTOCOL && protocols[1]) {
    return decodeWebSocketSubprotocolToken(protocols[1]);
  }
  return undefined;
}

export class CollabRoom extends BaseCollabRoom<CollabRoomBindings> {
  protected override async authenticateRequest(request: Request): Promise<string | null> {
    const config = readAccountServiceConfig(this.roomEnv);
    if (!config) return null;

    const origin = request.headers.get("Origin");
    if (
      origin !== null &&
      !isAllowedWebOrigin(config.webOrigin, origin) &&
      origin !== MOBILE_APP_ORIGIN &&
      origin !== DESKTOP_WORKBENCH_ORIGIN
    ) {
      return null;
    }

    const token = readBearerToken(request);
    if (!token) return null;

    const accounts = createAccountService(openDatabase(this.roomEnv.DB), config);
    const sessionAccount = await accounts.authenticate({
      headers: new Headers({ Authorization: `Bearer ${token}` }),
    });
    if (sessionAccount) return sessionAccount;
    return (await accounts.verifyAccountToken(token)) ?? null;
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

  protected override async registerRoomWithWorkspace(identity: CollabRoomIdentity): Promise<void> {
    await this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).registerRoom({
      roomId: identity.roomId,
      entityType: identity.entityType,
      entityId: identity.entityId,
    });
  }

  protected override async writeMarkdownSnapshot(
    identity: CollabRoomIdentity,
    markdown: string,
  ): Promise<void> {
    await this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).applyBodyMarkdownSnapshot(
      identity.workspaceId,
      {
        entityType: identity.entityType,
        entityId: identity.entityId,
        bodyKind: identity.bodyKind,
        markdown,
      },
    );
  }

  protected override async recordRevision(
    identity: CollabRoomIdentity,
    input: { readonly markdown: string; readonly editorAccountIds: readonly string[] },
  ): Promise<CollabRevisionSummary> {
    return this.roomEnv.WORKSPACE_STORE.getByName(identity.workspaceId).recordCollabRevision(
      identity.workspaceId,
      {
        roomId: identity.roomId,
        entityType: identity.entityType,
        entityId: identity.entityId,
        markdown: input.markdown,
        editorAccountIds: [...input.editorAccountIds],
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
