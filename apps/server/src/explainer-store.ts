import { HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler } from "@orpc/server/websocket";
import { getOrInitAccountPlan } from "@sigo/cloud-environments/server";
import {
  EXPLAINER_SYNC_PROTOCOL,
  type ExplainerPublicRequestInput,
  type ExplainerPublicRequestKey,
  type ExplainerReadActor,
  type FollowUp,
  type ExplainerCommentCommand,
  type FollowUpList,
  type FollowUpResult,
  type PostFollowUpComment,
  type ReadFollowUp,
  type SignedFollowUp,
  type WithdrawFollowUp,
  type ExplainerList,
  type PublicLinkCommand,
  type ExplainerPublishReceipt,
  type ExplainerSearchResult,
  type ExplainerThumbnail,
  type ExplainerThumbnailInput,
  type ExplainerShare,
  type ExplainerHistory,
  type ExplainerHistoryDays,
  type ExplainerSummary,
  type RecoverExplainer,
  type RestoreExplainerVersion,
  type ExplainerVersion,
  type ExplainerVersionKey,
  type ExplainerSourceComparison,
} from "@sigo/explainers/contract";
import {
  ExplainerKernel,
  explainerInitialSyncEvents,
  explainerSyncRouter,
  type FollowUpClaim,
  type FollowUpDeliveryScope,
  type FollowUpJob,
  type FollowUpOutcome,
  type FollowUpWriteMode,
  type ExplainerResult,
  type ValidatedPublication,
} from "@sigo/explainers/server";
import { openDurableObjectSqliteStore } from "@sigo/sqlite-store";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { openDatabase } from "./database.ts";
import { createExplainerBrowserRenderer } from "./explainer-browser-renderer.ts";
import {
  accountWorkspaceExplainerBytes,
  explainerWorkspaceMembership,
} from "./explainer-departures.ts";
import { publicExplainerStorage } from "./explainer-public-storage.ts";
import {
  deliverFollowUpCommentReply,
  notifyAddressedComments,
  privateExplainerContent,
} from "./explainer-store-comments.ts";
import { SyncSocketTransport } from "./sync-socket-transport.ts";
import { adaptSyncStorage, durableSyncAlarmScheduler } from "./sync-store-durable-object.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

interface ExplainerStoreBindings {
  DB: D1Database;
  EXPLAINER_CONTENT: R2Bucket;
  EXPLAINER_PUBLIC_CONTENT?: R2Bucket;
  EXPLAINER_BROWSER?: Parameters<typeof createExplainerBrowserRenderer>[0];
  WORKSPACE_STORE: DurableObjectNamespace<WorkspaceStore>;
}

const storageLimitGb = { free: 1, pro: 50, max: 250 };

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
    const publicBucket = env.EXPLAINER_PUBLIC_CONTENT;
    this.kernel = new ExplainerKernel(privateExplainerContent(env.EXPLAINER_CONTENT), {
      render: env.EXPLAINER_BROWSER && createExplainerBrowserRenderer(env.EXPLAINER_BROWSER),
      publicBucket:
        publicBucket &&
        publicExplainerStorage(publicBucket, env.EXPLAINER_CONTENT, () => this.accountId()),
      store: openDurableObjectSqliteStore(adaptSyncStorage(ctx.storage)),
      alarmScheduler: durableSyncAlarmScheduler(ctx.storage),
      async publicationBudget(accountId) {
        const [{ plan }, copies] = await Promise.all([
          getOrInitAccountPlan(openDatabase(env.DB), accountId),
          accountWorkspaceExplainerBytes(env.DB, env.WORKSPACE_STORE, accountId),
        ]);
        return storageLimitGb[plan] * 1_000_000_000 - copies;
      },
      workspaceCopies: {
        membership: (workspaceId, generation) =>
          explainerWorkspaceMembership(env.DB, this.accountId(), workspaceId, generation),
        deliver: (copy) =>
          env.WORKSPACE_STORE.getByName(copy.workspaceId).retainExplainer(this.accountId(), copy),
      },
      projectShare: (projection) =>
        env.WORKSPACE_STORE.getByName(projection.workspaceId).projectExplainerShare(
          this.accountId(),
          projection,
        ),
      onCommentsAddressed: (input) =>
        notifyAddressedComments(
          env.WORKSPACE_STORE,
          this.accountId(),
          (id, workspaceId, entryId) =>
            Boolean(this.kernel.sharing.summary(id, workspaceId, entryId)),
          input,
        ),
      onBroadcastChanges: (changes) =>
        this.sockets.broadcast(changes.map((change) => ({ type: "delta", change }))),
    });
  }

  publish(input: ValidatedPublication): Promise<ExplainerResult<ExplainerPublishReceipt>> {
    return this.kernel.publish(this.accountId(), input);
  }

  async search(query: string): Promise<ExplainerResult<ExplainerSearchResult>> {
    return this.kernel.search(query);
  }

  searchShared(
    query: string,
    workspaceId: string,
    entries: readonly { id: string; entryId: string }[],
  ): Promise<ExplainerResult<ExplainerSearchResult>> {
    return this.kernel.search(query, { workspaceId, entries });
  }

  async sharedThumbnail(
    id: string,
    workspaceId: string,
    entryId: string,
    input: Omit<ExplainerThumbnailInput, "id">,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerThumbnail | null> {
    if (!this.sharedSummary(id, workspaceId, entryId)) return null;
    const result = await this.kernel.thumbnail({ ...input, id }, days);
    return result.ok && this.sharedSummary(id, workspaceId, entryId) ? result.value : null;
  }

  thumbnail(
    input: ExplainerThumbnailInput,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerResult<ExplainerThumbnail>> {
    return this.kernel.thumbnail(input, days);
  }

  publicLink(id: string, command?: PublicLinkCommand, name?: string | null) {
    return this.kernel.publicLink(id, command, name);
  }

  takeDownPublicLink(id: string, decisionId: string, reportedSlug: string) {
    return this.kernel.takeDownPublicLink({ id, decisionId, reportedSlug });
  }

  share(id: string) {
    return this.kernel.sharing.share(id);
  }

  shareTargets() {
    return this.kernel.sharing.targets();
  }

  updateShare(
    id: string,
    target: Pick<ExplainerShare, "workspaceId" | "projectId"> | null,
    expectedEntry?: Pick<ExplainerShare, "workspaceId" | "entryId"> | null,
    expectedVersion?: number,
  ) {
    return this.kernel.sharing.update(id, target, expectedEntry, expectedVersion);
  }

  sharedSummary(id: string, workspaceId: string, entryId: string) {
    return this.kernel.sharing.summary(id, workspaceId, entryId);
  }

  async mutateSharedComments(input: {
    id: string;
    workspaceId: string;
    entryId: string;
    accountId: string;
    rosterVersion: number;
    command: ExplainerCommentCommand;
    historyDays: ExplainerHistoryDays;
  }) {
    const { id, workspaceId, entryId, command } = input;
    return this.kernel.sharing.withActiveShare(id, workspaceId, entryId, async () => {
      if (command.kind === "create") {
        const version = await this.kernel.version(
          { id, version: command.version },
          input.historyDays,
        );
        if (!version.ok) return version.code === "STORAGE_UNAVAILABLE" ? "unavailable" : "missing";
      }
      return this.env.WORKSPACE_STORE.getByName(workspaceId).explainerComments({
        workspaceId,
        entryId,
        accountId: input.accountId,
        rosterVersion: input.rosterVersion,
        write: { authorId: this.accountId(), command },
      });
    });
  }

  async sourceComparison(key: ExplainerVersionKey, days: ExplainerHistoryDays) {
    return this.kernel.sourceComparisons.read(key, days);
  }

  async sourceComparisonStatus(key: ExplainerVersionKey, days: ExplainerHistoryDays) {
    return this.kernel.sourceComparisons.readStatus(key, days);
  }

  async recordSourceComparison(
    key: ExplainerVersionKey,
    days: ExplainerHistoryDays,
    comparison: ExplainerSourceComparison,
  ) {
    return this.kernel.sourceComparisons.save(key, days, comparison);
  }

  async sharedSourceComparison(
    key: ExplainerVersionKey,
    workspaceId: string,
    entryId: string,
    days: ExplainerHistoryDays,
  ) {
    if (!this.kernel.sharing.summary(key.id, workspaceId, entryId)) return;
    const comparison = this.kernel.sourceComparisons.read(key, days);
    if (comparison === undefined) return;
    return { changed: comparison?.changes.length ?? null };
  }

  async sharedVersion(
    id: string,
    workspaceId: string,
    entryId: string,
    days: ExplainerHistoryDays,
    version?: number,
  ) {
    const summary = this.kernel.sharing.summary(id, workspaceId, entryId);
    if (!summary) return null;
    const content = await this.kernel.version({ id, version: version ?? summary.version }, days);
    const latest = this.kernel.sharing.summary(id, workspaceId, entryId);
    if (!latest) return null;
    if (!content.ok) return content.code === "STORAGE_UNAVAILABLE" ? "unavailable" : null;
    return {
      html: content.value.html,
      title: content.value.title,
      version: content.value.version,
      updatedAt: content.value.publishedAt,
      latestVersion: latest.version,
      sourceChanged: this.kernel.sourceComparisons.read(content.value, days)?.changes.length,
    };
  }

  async list(): Promise<ExplainerResult<ExplainerList>> {
    return this.kernel.list();
  }

  async version(
    key: ExplainerVersionKey,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerResult<ExplainerVersion>> {
    const version = await this.kernel.version(key, days);
    if (version.ok) {
      const sourceComparison = this.kernel.sourceComparisons.read(key, days);
      if (sourceComparison) return { ok: true, value: { ...version.value, sourceComparison } };
    }
    return version;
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

  delete(id: string, version?: number): Promise<ExplainerResult<ExplainerSummary>> {
    return this.kernel.delete(id, version);
  }

  inspect(id: string) {
    return this.kernel.agentAccess.inspect(id) ?? null;
  }

  requestPublicLink(input: ExplainerPublicRequestInput) {
    return this.kernel.agentAccess.requestPublicLink(input);
  }

  listPublicRequests() {
    return this.kernel.agentAccess.listPublicRequests();
  }

  declinePublicRequest(input: ExplainerPublicRequestKey) {
    return this.kernel.agentAccess.declinePublicRequest(input);
  }

  readForAgent(
    id: string,
    version: number | undefined,
    days: ExplainerHistoryDays,
    actor: Extract<ExplainerReadActor, { kind: "native" }>,
  ) {
    return this.kernel.agentAccess.readForAgent(id, version, days, actor);
  }

  listReadReceipts(id: string) {
    return this.kernel.agentAccess.listReadReceipts(id);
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
    return this.kernel.followUps.list(id);
  }

  enqueueFollowUp(
    input: SignedFollowUp,
    mode: FollowUpWriteMode,
    days: ExplainerHistoryDays,
  ): Promise<FollowUpResult<FollowUp>> {
    const accountId = this.ctx.id.name;
    if (!accountId) throw new Error("ExplainerStore requires an Account name");
    return this.kernel.followUps.enqueue(accountId, input, mode, days);
  }

  withdrawFollowUp(input: WithdrawFollowUp): Promise<FollowUpResult<FollowUp>> {
    return this.kernel.followUps.withdraw(input);
  }

  markFollowUpRead(input: ReadFollowUp): Promise<FollowUpResult<FollowUp>> {
    return this.kernel.followUps.markRead(input);
  }

  postFollowUpComment(
    input: PostFollowUpComment,
    days: ExplainerHistoryDays,
  ): Promise<FollowUpResult<FollowUp>> {
    return this.kernel.followUps.postComment(input, days, (request) =>
      deliverFollowUpCommentReply(this.env, this.accountId(), request),
    );
  }

  pullFollowUp(environmentId: string, days: ExplainerHistoryDays): Promise<FollowUpJob | null> {
    return this.kernel.followUps.pull(environmentId, days);
  }

  claimFollowUp(scope: FollowUpDeliveryScope, input: FollowUpClaim): Promise<boolean> {
    return this.kernel.followUps.claim(scope, input);
  }

  recordFollowUpOutcome(scope: FollowUpDeliveryScope, input: FollowUpOutcome): Promise<boolean> {
    return this.kernel.followUps.outcome(scope, input);
  }

  retainDepartedShares(workspaceId: string): Promise<void> {
    return this.kernel.sharing.reconcileDeparted(workspaceId);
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
