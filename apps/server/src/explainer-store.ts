import { HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler } from "@orpc/server/websocket";
import {
  EXPLAINER_SYNC_PROTOCOL,
  type ExplainerList,
  type ExplainerShare,
  type ExplainerVersion,
  type ExplainerVersionKey,
} from "@sigo/explainers/contract";
import {
  ExplainerKernel,
  explainerInitialSyncEvents,
  explainerSyncRouter,
  type ExplainerContent,
  type ExplainerResult,
  type ValidatedPublication,
} from "@sigo/explainers/server";
import { openDurableObjectSqliteStore } from "@sigo/sqlite-store";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { SyncSocketTransport } from "./sync-socket-transport.ts";
import { adaptSyncStorage, durableSyncAlarmScheduler } from "./sync-store-durable-object.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

interface ExplainerStoreBindings {
  EXPLAINER_CONTENT: R2Bucket;
  WORKSPACE_STORE: DurableObjectNamespace<WorkspaceStore>;
}

function privateContent(bucket: R2Bucket): ExplainerContent {
  return {
    async put(key, html) {
      const result = await bucket.put(key, html, { onlyIf: { etagDoesNotMatch: "*" } });
      if (!result) throw new Error("An Explainer version object already exists");
    },
    async get(key) {
      return (await bucket.get(key))?.text();
    },
    delete: (keys) => bucket.delete(keys),
  };
}

const attachmentSchema = z.object({ socketId: z.uuid(), syncStreamId: z.string().nullable() });
type Attachment = z.infer<typeof attachmentSchema>;

function readAttachment(socket: WebSocket): Attachment | null {
  const parsed = attachmentSchema.safeParse(socket.deserializeAttachment());
  return parsed.success ? parsed.data : null;
}

export class ExplainerStore extends DurableObject<ExplainerStoreBindings> {
  private readonly kernel: ExplainerKernel;
  private readonly sockets: SyncSocketTransport<Attachment>;
  private readonly rpc = new RPCHandler(explainerSyncRouter, {
    plugins: [new HibernationPlugin()],
  });

  constructor(ctx: DurableObjectState, env: ExplainerStoreBindings) {
    super(ctx, env);
    this.sockets = new SyncSocketTransport(ctx, readAttachment);
    this.kernel = new ExplainerKernel(privateContent(env.EXPLAINER_CONTENT), {
      store: openDurableObjectSqliteStore(adaptSyncStorage(ctx.storage)),
      alarmScheduler: durableSyncAlarmScheduler(ctx.storage),
      projectShare: (projection) =>
        env.WORKSPACE_STORE.getByName(projection.workspaceId).projectExplainerShare(
          this.accountId(),
          projection,
        ),
      onBroadcastChanges: (changes) =>
        this.sockets.broadcast(changes.map((change) => ({ type: "delta", change }))),
    });
  }

  private accountId(): string {
    const accountId = this.ctx.id.name;
    if (!accountId) throw new Error("ExplainerStore requires an Account name");
    return accountId;
  }

  publish(input: ValidatedPublication): Promise<ExplainerResult<ExplainerVersionKey>> {
    return this.kernel.publish(this.accountId(), input);
  }

  share(id: string) {
    return this.kernel.share(id);
  }

  shareTargets() {
    return this.kernel.shareTargets();
  }

  updateShare(
    id: string,
    target: Pick<ExplainerShare, "workspaceId" | "projectId"> | null,
    expectedEntry?: Pick<ExplainerShare, "workspaceId" | "entryId">,
  ) {
    return this.kernel.updateShare(id, target, expectedEntry);
  }

  sharedSummary(id: string, workspaceId: string, entryId: string) {
    return this.kernel.sharedSummary(id, workspaceId, entryId);
  }

  async sharedVersion(id: string, workspaceId: string, entryId: string, version?: number) {
    const summary = this.kernel.sharedSummary(id, workspaceId, entryId);
    if (!summary) return null;
    const content = await this.kernel.version({ id, version: version ?? summary.version });
    const latest = this.kernel.sharedSummary(id, workspaceId, entryId);
    if (!latest) return null;
    if (!content.ok) return content.code === "STORAGE_UNAVAILABLE" ? "unavailable" : null;
    return {
      html: content.value.html,
      title: content.value.title,
      version: content.value.version,
      updatedAt: content.value.publishedAt,
      latestVersion: latest.version,
    };
  }

  async list(): Promise<ExplainerResult<ExplainerList>> {
    return this.kernel.list();
  }

  version(key: ExplainerVersionKey): Promise<ExplainerResult<ExplainerVersion>> {
    return this.kernel.version(key);
  }

  async purge(): Promise<void> {
    for (const socket of this.ctx.getWebSockets()) socket.close(4403, "account_deleted");
    await this.kernel.purge();
  }

  override fetch(request: Request): Response {
    return this.sockets.open(request, EXPLAINER_SYNC_PROTOCOL, {
      socketId: crypto.randomUUID(),
      syncStreamId: null,
    });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = readAttachment(ws);
    if (!attachment) {
      ws.close(1008, "invalid_session");
      return;
    }
    await this.rpc.message(ws, message, {
      context: {
        subscribe: (streamId, sinceSeq) => {
          const ready = this.kernel
            .subscribe(sinceSeq, (initial) => {
              if (!initial) {
                ws.close(4403, "account_deleted");
                return;
              }
              this.sockets.subscribe(ws, streamId, attachment, explainerInitialSyncEvents(initial));
            })
            .catch(() => ws.close(1011, "sync_unavailable"));
          this.ctx.waitUntil(ready);
        },
      },
    });
  }

  override webSocketClose(ws: WebSocket): void {
    this.rpc.close(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.rpc.close(ws);
  }

  override async alarm(): Promise<void> {
    await this.kernel.alarm();
  }
}
