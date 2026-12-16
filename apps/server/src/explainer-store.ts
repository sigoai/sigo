import { HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler } from "@orpc/server/websocket";
import {
  EXPLAINER_SYNC_PROTOCOL,
  type FollowUp,
  type FollowUpList,
  type FollowUpResult,
  type SignedFollowUp,
  type WithdrawFollowUp,
  type ExplainerList,
  type ExplainerHistory,
  type ExplainerHistoryDays,
  type ExplainerSummary,
  type RecoverExplainer,
  type RestoreExplainerVersion,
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
    async purgePrefix(prefix) {
      while (true) {
        const page = await bucket.list({ prefix, limit: 1000 });
        if (page.objects.length === 0) return;
        await bucket.delete(page.objects.map(({ key }) => key));
      }
    },
  };
}

const attachmentSchema = z.object({ socketId: z.uuid(), syncStreamId: z.string().nullable() });
type Attachment = z.infer<typeof attachmentSchema>;

function readAttachment(socket: WebSocket): Attachment | null {
  const parsed = attachmentSchema.safeParse(socket.deserializeAttachment());
  return parsed.success ? parsed.data : null;
}

export class ExplainerStore extends DurableObject<{ EXPLAINER_CONTENT: R2Bucket }> {
  private readonly kernel: ExplainerKernel;
  private readonly sockets: SyncSocketTransport<Attachment>;
  private readonly rpc = new RPCHandler(explainerSyncRouter, {
    plugins: [new HibernationPlugin()],
  });

  constructor(ctx: DurableObjectState, env: { EXPLAINER_CONTENT: R2Bucket }) {
    super(ctx, env);
    this.sockets = new SyncSocketTransport(ctx, readAttachment);
    this.kernel = new ExplainerKernel(privateContent(env.EXPLAINER_CONTENT), {
      store: openDurableObjectSqliteStore(adaptSyncStorage(ctx.storage)),
      alarmScheduler: durableSyncAlarmScheduler(ctx.storage),
      onBroadcastChanges: (changes) =>
        this.sockets.broadcast(changes.map((change) => ({ type: "delta", change }))),
    });
  }

  publish(input: ValidatedPublication): Promise<ExplainerResult<ExplainerVersionKey>> {
    return this.kernel.publish(this.accountId(), input);
  }

  async list(): Promise<ExplainerResult<ExplainerList>> {
    return this.kernel.list();
  }

  version(
    key: ExplainerVersionKey,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerResult<ExplainerVersion>> {
    return this.kernel.version(key, days);
  }

  async history(
    id: string,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerResult<ExplainerHistory>> {
    return this.kernel.history(id, days);
  }

  restoreVersion(
    input: RestoreExplainerVersion,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerResult<ExplainerVersionKey>> {
    return this.kernel.restoreVersion(this.accountId(), input, days);
  }

  recordUse(id: string): Promise<ExplainerResult<ExplainerSummary>> {
    return this.kernel.recordUse(id);
  }

  delete(id: string): Promise<ExplainerResult<ExplainerSummary>> {
    return this.kernel.delete(id);
  }

  recover(input: RecoverExplainer): Promise<ExplainerResult<ExplainerSummary>> {
    return this.kernel.recover(input);
  }

  private accountId(): string {
    const accountId = this.ctx.id.name;
    if (!accountId) throw new Error("ExplainerStore requires an Account name");
    return accountId;
  }

  async listFollowUps(id: string): Promise<FollowUpResult<FollowUpList>> {
    return this.kernel.listFollowUps(id);
  }

  enqueueFollowUp(
    input: SignedFollowUp,
    retarget: boolean,
    days: ExplainerHistoryDays,
  ): Promise<FollowUpResult<FollowUp>> {
    const accountId = this.ctx.id.name;
    if (!accountId) throw new Error("ExplainerStore requires an Account name");
    return this.kernel.enqueueFollowUp(accountId, input, retarget, days);
  }

  withdrawFollowUp(input: WithdrawFollowUp): Promise<FollowUpResult<FollowUp>> {
    return this.kernel.withdrawFollowUp(input);
  }

  async purge(): Promise<void> {
    for (const socket of this.ctx.getWebSockets()) socket.close(4403, "account_deleted");
    await this.kernel.purge(this.accountId());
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
    await this.kernel.alarm(this.accountId());
  }
}
