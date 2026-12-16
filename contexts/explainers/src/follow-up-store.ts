import type { SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";

import type { ExplainerCommentAnswerAttribution } from "./comment-contract.ts";
import type {
  ExplainerHistoryDays,
  ExplainerSummary,
  ExplainerVersion,
  ExplainerVersionKey,
} from "./contract.ts";
import type { FollowUpWriteMode } from "./follow-up-api.ts";
import type { FollowUpCommentQuote, PostFollowUpComment } from "./follow-up-comment-contract.ts";
import { markCommentPostRecorded, prepareCommentPost } from "./follow-up-comment-post.ts";
import {
  type FollowUp,
  type FollowUpList,
  type FollowUpResult,
  type ReadFollowUp,
  type SignedFollowUp,
  type WithdrawFollowUp,
} from "./follow-up-contract.ts";
import {
  type FollowUpClaim,
  type FollowUpDeliveryScope,
  type FollowUpJob,
  type FollowUpOutcome,
} from "./follow-up-delivery-contract.ts";
import { emitFollowUpInboxDelete, emitFollowUpInboxUpsert } from "./follow-up-inbox.ts";
import { followUpHash, followUpSigningBytes, verifyFollowUpProof } from "./follow-up-proof.ts";
import { FollowUpQueue } from "./follow-up-queue.ts";
import type { ExplainerResult } from "./server.ts";
import { markExplainerUsed } from "./store-lifecycle.ts";

export { listFollowUpInboxItems } from "./follow-up-inbox.ts";
export { followUpMigrations } from "./follow-up-queue.ts";

export async function verifyFollowUpSource(
  input: SignedFollowUp,
  version: ExplainerResult<ExplainerVersion>,
): Promise<"NOT_FOUND" | "STORAGE_UNAVAILABLE" | "INVALID_FOLLOW_UP_PROOF" | undefined> {
  if (!version.ok) return version.code === "STORAGE_UNAVAILABLE" ? version.code : "NOT_FOUND";
  const launch = input.launch;
  const origin = version.value.origin;
  if (
    launch &&
    (launch.repositoryIdentity !== origin?.repository?.identity ||
      launch.commit !== origin?.repository?.commit ||
      launch.agent !== origin?.conversation?.agent)
  )
    return "INVALID_FOLLOW_UP_PROOF";
  const [html, note] = await Promise.all([
    followUpHash(version.value.html),
    followUpHash(version.value.sourceNote),
  ]);
  if (input.htmlDigest !== html || input.sourceNoteDigest !== note)
    return "INVALID_FOLLOW_UP_PROOF";
}

interface FollowUpDependencies {
  sqlite: SqliteStore;
  sync: SyncStore;
  current(id: string): ExplainerSummary | undefined;
  activeShare(id: string): { workspaceId: string; entryId: string } | null;
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  version(
    key: ExplainerVersionKey,
    days: ExplainerHistoryDays,
  ): Promise<ExplainerResult<ExplainerVersion>>;
  onCommentsAddressed?:
    | ((input: {
        id: string;
        version: number;
        commentQuotes: FollowUpCommentQuote[];
      }) => Promise<void>)
    | undefined;
}

export class ExplainerFollowUps {
  private readonly deps: FollowUpDependencies;
  private readonly queue: FollowUpQueue;

  constructor(deps: FollowUpDependencies) {
    this.deps = deps;
    this.queue = new FollowUpQueue(deps.sqlite);
  }

  list(id: string): FollowUpResult<FollowUpList> {
    this.deps.sync.ensureMigrated();
    if (!this.deps.current(id)) return { ok: false, code: "NOT_FOUND" };
    return { ok: true, value: this.queue.list(id) };
  }

  pull(environmentId: string, days: ExplainerHistoryDays): Promise<FollowUpJob | null> {
    return this.deps.exclusive(async () => {
      this.deps.sync.ensureMigrated();
      for (const intent of this.queue.pending(environmentId)) {
        const version = await this.deps.version(intent, days);
        if (version.ok)
          return { intent, html: version.value.html, sourceNote: version.value.sourceNote };
      }
      return null;
    });
  }

  claim(scope: FollowUpDeliveryScope, input: FollowUpClaim): Promise<boolean> {
    return this.deps.exclusive(async () => {
      this.deps.sync.ensureMigrated();
      if (!this.deps.current(input.id)) return false;
      return this.deps.sync.write(Date.now(), (system) =>
        new FollowUpQueue(system.tx).claim(scope, input),
      );
    });
  }

  outcome(scope: FollowUpDeliveryScope, input: FollowUpOutcome): Promise<boolean> {
    return this.deps.exclusive(async () => {
      this.deps.sync.ensureMigrated();
      if (!this.deps.current(input.id)) return false;
      const now = Date.now();
      const outcome = await this.deps.sync.write(now, (system) => {
        const result = new FollowUpQueue(system.tx).outcome(scope, input, now);
        if (result.accepted && result.inboxUpdated) {
          emitFollowUpInboxUpsert(system, input.id, input.followUpId);
        }
        return result;
      });
      if (outcome.accepted && outcome.addressed && this.deps.onCommentsAddressed) {
        await this.deps.onCommentsAddressed(outcome.addressed);
      }
      return outcome.accepted;
    });
  }

  enqueue(
    accountId: string,
    input: SignedFollowUp,
    mode: FollowUpWriteMode,
    days: ExplainerHistoryDays,
  ): Promise<FollowUpResult<FollowUp>> {
    return this.deps.exclusive(async () => {
      this.deps.sync.ensureMigrated();
      const summary = this.deps.current(input.id);
      if (!summary) return { ok: false, code: "NOT_FOUND" };
      if (!(await verifyFollowUpProof(accountId, input)))
        return { ok: false, code: "INVALID_FOLLOW_UP_PROOF" };
      if (mode === "enqueue" && input.commentQuotes?.length) {
        const share = this.deps.activeShare(input.id);
        if (
          !share ||
          input.commentQuotes.some(
            (quote) => quote.workspaceId !== share.workspaceId || quote.entryId !== share.entryId,
          )
        )
          return { ok: false, code: "FOLLOW_UP_CONFLICT" };
      }
      let originEnvironmentId: string | undefined;
      if (mode !== "retarget" || input.launch) {
        const version = await this.deps.version(input, days);
        const error = await verifyFollowUpSource(input, version);
        if (error) return { ok: false, code: error };
        if (version.ok) originEnvironmentId = version.value.origin?.environmentId;
      }
      const digest = await followUpHash(followUpSigningBytes(accountId, input));
      const now = Date.now();
      return this.deps.sync.write(now, (system) => {
        const { changed, clearedInbox, ...result } = new FollowUpQueue(system.tx).write(
          input,
          mode,
          digest,
          now,
          originEnvironmentId,
        );
        if (changed) markExplainerUsed(system, summary, now);
        if (clearedInbox) emitFollowUpInboxDelete(system, input.followUpId);
        return result;
      });
    });
  }

  withdraw(input: WithdrawFollowUp): Promise<FollowUpResult<FollowUp>> {
    return this.deps.exclusive(async () => {
      this.deps.sync.ensureMigrated();
      const summary = this.deps.current(input.id);
      if (!summary) return { ok: false, code: "NOT_FOUND" };
      return this.queue.withdraw(input);
    });
  }

  markRead(input: ReadFollowUp): Promise<FollowUpResult<FollowUp>> {
    return this.deps.exclusive(async () => {
      this.deps.sync.ensureMigrated();
      const summary = this.deps.current(input.id);
      if (!summary) return { ok: false, code: "NOT_FOUND" };
      const now = Date.now();
      return this.deps.sync.write(now, (system) => {
        const { changed, ...result } = new FollowUpQueue(system.tx).markRead(input, now);
        if (changed) emitFollowUpInboxUpsert(system, input.id, input.followUpId);
        return result;
      });
    });
  }

  postComment(
    input: PostFollowUpComment,
    days: ExplainerHistoryDays,
    deliver: (request: {
      workspaceId: string;
      entryId: string;
      threadId: string;
      replyId: string;
      text: string;
      answeredBy: ExplainerCommentAnswerAttribution;
    }) => Promise<"updated" | "unchanged" | "missing" | "forbidden" | "conflict" | "unavailable">,
  ): Promise<FollowUpResult<FollowUp>> {
    return this.deps.exclusive(async () => {
      this.deps.sync.ensureMigrated();
      const summary = this.deps.current(input.id);
      if (!summary) return { ok: false, code: "NOT_FOUND" };
      const versionResult = await this.deps.version(
        { id: input.id, version: summary.version },
        days,
      );
      const originAgent = versionResult.ok
        ? versionResult.value.origin?.conversation?.agent
        : undefined;
      const prepared = await prepareCommentPost(
        this.deps.sqlite,
        input.id,
        input.followUpId,
        input.threadId,
        originAgent,
      );
      if (!prepared.ok) return prepared;
      if (prepared.value.alreadyPosted) return { ok: true, value: prepared.value.alreadyPosted };
      const { quote, answer, replyId, answeredBy } = prepared.value;
      if (!quote || !answer || !replyId || !answeredBy)
        return { ok: false, code: "FOLLOW_UP_CONFLICT" };
      const share = this.deps.activeShare(input.id);
      if (!share || share.workspaceId !== quote.workspaceId || share.entryId !== quote.entryId)
        return { ok: false, code: "NOT_FOUND" };
      const outcome = await deliver({
        workspaceId: quote.workspaceId,
        entryId: quote.entryId,
        threadId: quote.threadId,
        replyId,
        text: answer,
        answeredBy,
      });
      if (outcome === "unavailable") return { ok: false, code: "STORAGE_UNAVAILABLE" };
      if (outcome === "conflict") return { ok: false, code: "FOLLOW_UP_CONFLICT" };
      if (outcome !== "updated" && outcome !== "unchanged") return { ok: false, code: "NOT_FOUND" };
      const now = Date.now();
      return this.deps.sync.write(now, (system) =>
        markCommentPostRecorded(
          system.tx,
          input.id,
          input.followUpId,
          input.threadId,
          replyId,
          now,
        ),
      );
    });
  }
}
