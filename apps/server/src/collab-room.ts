import { createAccountService, readAccountServiceConfig } from "@sigo/accounts/server";
import { fenced } from "@sigo/collab/room";
import {
  BaseCollabRoom,
  type CollabAdmissionResult,
  type CollabBodySettledPayload,
  type CollabRoomIdentity,
} from "@sigo/collab/room";
import {
  COLLAB_ROOM_PROTOCOL,
  COLLAB_XML_FRAGMENT_NAME,
  type DocumentCommentPosition,
  type ResolvedDocumentComment,
  createDocumentCommentResolver,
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
import { withObjectAdmission, workspaceIdOf } from "./workspace-admission.ts";
import { pinRoom, readSlice, type CaptureRequest } from "./workspace-store-capture.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

// Per-rich-text-body SQLite-backed Durable Object (ADR-0060).
// Lives in `sigo-server` (never `sigo-relay`). Named `<workspaceId>/task-description:<taskId>` and reached on the
// API origin at `/v1/workspaces/:id/rooms/:roomId`. All Yjs / `y-partyserver` operations live inside `@sigo/collab`.

export interface CollabRoomBindings extends Cloudflare.Env {
  WORKSPACE_GRANTS: import("./workspace-admission.ts").GrantNamespace;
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
  override readonly admitWork = async <T>(run: () => Promise<T>, method: string): Promise<T> => {
    if (method === "purgeStorage" || method === "hasPersistedState") {
      const id = workspaceIdOf(this.storeBinding());
      if (await this.roomEnv.WORKSPACE_GRANTS.getByName(id).confirmedPurge(id)) return run();
    }
    return withObjectAdmission(this.ctx, this.roomEnv.WORKSPACE_GRANTS, run);
  };
  private storeBinding() {
    const id = this.ctx.id.name?.split("/")[0];
    if (!id) throw new Error("Missing room binding");
    return id;
  }
  pinRecoverySlice(request: CaptureRequest) {
    return pinRoom(this.ctx.storage, request);
  }
  readRecoverySlice(pointId: string, name: string, offset: number) {
    return readSlice(this.ctx.storage, "collab", pointId, name, offset);
  }
  async sealForRecovery(operationId: string) {
    await this.ctx.storage.put("sealed-operation", operationId);
    for (const socket of this.ctx.getWebSockets()) socket.close(1013, "workspace_recovering");
  }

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
    return this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding()).getCollabAdmission(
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
    return this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding()).getTaskDescriptionConversion(
      identity.workspaceId,
      identity.entityId,
      operationId,
    );
  }

  protected override reserveDescriptionConversionWrite(
    identity: CollabRoomIdentity,
    accountId: string,
    operationId: string,
  ) {
    return this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding()).reserveTaskDescriptionWrite(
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
      this.storeBinding(),
    ).undoTaskDescriptionConversion(identity.workspaceId, identity.entityId, input);
  }

  @fenced
  async editTaskDescription(
    input: Parameters<WorkspaceStore["commitTaskEdit"]>[1],
    edit: { mutationId: string; accountId: string; markdown: string; expected: string },
  ) {
    const identity = this.resolveIdentity();
    if (!identity) return { kind: "unavailable" as const };
    return this.withTaskEdit(edit, async () => {
      const result = await this.roomEnv.WORKSPACE_STORE.getByName(
        this.storeBinding(),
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
    return this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding()).hasTaskEditReceipt(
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
      this.storeBinding(),
    ).reserveTaskDescriptionWrite(identity.workspaceId, {
      accountId,
      taskId: identity.entityId,
    });
    return admission === "allowed";
  }

  protected override async getSeedMarkdown(identity: CollabRoomIdentity): Promise<string | null> {
    const seed = await this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding()).getCollabSeed(
      identity,
    );
    return seed?.seedMarkdown ?? null;
  }

  protected override async getSeedTitle(identity: CollabRoomIdentity): Promise<string | null> {
    const seed = await this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding()).getCollabSeed(
      identity,
    );
    return seed?.seedTitle ?? null;
  }

  protected override async registerRoomWithWorkspace(
    identity: CollabRoomIdentity,
    generation?: number,
  ): Promise<void> {
    await this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding()).registerRoom({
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
    await this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding()).setRoomOpen(
      identity.roomId,
      open,
    );
  }

  protected override async setRoomGeneration(
    identity: CollabRoomIdentity,
    generation: number,
  ): Promise<void> {
    await this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding()).setRoomGeneration(
      identity.roomId,
      generation,
    );
  }

  private stopTrackingBlocks: (() => void) | undefined;
  private readonly livePositions = new Map<string, DocumentCommentPosition>();

  protected override resetRoomSeed(): void {
    this.stopTrackingBlocks?.();
    this.stopTrackingBlocks = undefined;
    this.livePositions.clear();
    super.resetRoomSeed();
  }

  // Undo and moves insert new Yjs items. Capture the exact quote while it is still
  // present, before the next keystroke can change it. Only settle contacts the store.
  private trackInsertedBlocks(generation: number): void {
    const fragment = this.document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const inserted: Parameters<typeof fragment.observeDeep>[0] = (events) => {
      try {
        // Ignore character edits. Only insertions into XML containers can add blocks.
        if (
          !events.some(
            (event) => event.target instanceof fragment.constructor && event.changes.added.size > 0,
          )
        )
          return;
        const binding = createDocumentCommentResolver(this.document, generation);
        for (const [id, position] of this.livePositions) {
          const range = binding.resolve(position);
          if (range.state !== "anchored") continue;
          const restored = binding.capture(range.from, range.to);
          if (restored) this.livePositions.set(id, restored);
        }
      } catch {
        // A projection must not interrupt body updates. Recompute on settle.
      }
    };
    fragment.observeDeep(inserted);
    this.stopTrackingBlocks = () => fragment.unobserveDeep(inserted);
  }

  private recoverPositions(
    anchors: readonly { id: string; anchor: DocumentCommentPosition }[],
    generation: number,
  ) {
    const pending = this.collabStorage.commentRebinds.read();
    for (const { id, anchor } of anchors) {
      const endpoints = pending.get(id);
      if (
        endpoints &&
        anchor.generation !== generation &&
        this.livePositions.get(id)?.generation !== generation
      )
        this.livePositions.set(id, { ...anchor, ...endpoints, generation });
    }
    return pending.size > 0;
  }

  protected override async loadCommentPositions(identity: CollabRoomIdentity) {
    const store = this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding());
    const anchors = await store.getDocumentCommentAnchors(identity.workspaceId, identity.entityId);
    if (!anchors.length) return null;
    const ranges = new Map<string, ResolvedDocumentComment>();
    return {
      capture: () => {
        const generation = this.collabStorage.getGeneration();
        this.recoverPositions(anchors, generation);
        const binding = createDocumentCommentResolver(this.document, generation);
        for (const { id, anchor } of anchors) {
          const tracked = this.livePositions.get(id);
          ranges.set(id, binding.resolve(tracked?.generation === generation ? tracked : anchor));
        }
      },
      rebind: () => this.refreshCommentPositions(identity, anchors, ranges),
    };
  }

  protected override async writeMarkdownSnapshot(
    identity: CollabRoomIdentity,
    markdown: string,
    settled?: CollabBodySettledPayload,
  ): Promise<void> {
    const store = this.roomEnv.WORKSPACE_STORE.getByName(this.storeBinding());
    const doc = this.document;
    const { anchors } = await store.applyBodyMarkdownSnapshot(identity.workspaceId, {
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
    });
    if (doc === this.document) await this.refreshCommentPositions(identity, anchors);
  }

  private async refreshCommentPositions(
    identity: CollabRoomIdentity,
    anchors: readonly { id: string; anchor: DocumentCommentPosition }[],
    ranges?: ReadonlyMap<string, ResolvedDocumentComment>,
  ) {
    this.stopTrackingBlocks?.();
    this.stopTrackingBlocks = undefined;
    if (!anchors.length || this.purged) {
      this.livePositions.clear();
      return;
    }
    try {
      const generation = this.collabStorage.getGeneration();
      const binding = createDocumentCommentResolver(this.document, generation);
      const retry = !ranges && this.recoverPositions(anchors, generation);
      this.trackInsertedBlocks(generation);
      const changes = anchors.flatMap(({ id, anchor: before }) => {
        const tracked = this.livePositions.get(id);
        const range =
          ranges?.get(id) ?? binding.resolve(tracked?.generation === generation ? tracked : before);
        const anchor =
          range.state === "anchored"
            ? binding.capture(range.from, range.to)
            : { ...before, state: range.state };
        this.livePositions.set(id, anchor ?? before);
        if (
          !anchor ||
          (before.start === anchor.start &&
            before.end === anchor.end &&
            before.blockId === anchor.blockId &&
            before.generation === anchor.generation &&
            before.state === anchor.state &&
            before.quote === anchor.quote)
        )
          return [];
        return [{ id, before, anchor }];
      });
      if (ranges)
        this.collabStorage.commentRebinds.replace(
          changes.filter(({ anchor }) => anchor.generation === generation),
        );
      if (changes.length)
        await this.roomEnv.WORKSPACE_STORE.getByName(
          this.storeBinding(),
        ).writeDocumentCommentAnchors(identity.workspaceId, identity.entityId, changes);
      if ((ranges || retry) && !this.purged && this.collabStorage.getGeneration() === generation)
        this.collabStorage.commentRebinds.replace([]);
    } catch {
      // Readers resolve the last stored positions locally. Retry on the next body settle.
      console.warn("Document comment positions will refresh on the next settle.", identity.roomId);
    }
  }

  protected override async recordRevision(
    identity: CollabRoomIdentity,
    input: CollabRevisionInput,
  ): Promise<CollabRevisionSummary | null> {
    const revision = await this.roomEnv.WORKSPACE_STORE.getByName(
      this.storeBinding(),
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

  @fenced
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
        this.storeBinding(),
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
      this.storeBinding(),
    ).getCollabRevision(identity.workspaceId, revisionId, identity.roomId);
    return collabRevisionDetailSchema.nullable().parse(result);
  }
}
