import { fenced } from "@sigo/collab/room";
import type { ExplainerThumbnailWidth } from "@sigo/explainers/contract";
import type { ExplainerShareProjection, ExplainerWorkspaceCopy } from "@sigo/explainers/server";
import type { SqliteStore } from "@sigo/sqlite-store";
import type { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { DurableObject } from "cloudflare:workers";

import {
  accessWorkspaceExplainerComments,
  markWorkspaceExplainerCommentsAddressed,
  type WorkspaceExplainerCommentAccess,
} from "./workspace-explainer-comments.ts";
import {
  changeRetainedExplainer,
  readRetainedExplainerObject,
  retainedExplainerBytes,
  retainWorkspaceExplainer,
  searchRetainedExplainers,
} from "./workspace-explainer-copies.ts";
import {
  emitWorkspaceExplainerDiscussionChange,
  projectWorkspaceExplainerShare,
  readWorkspaceExplainerEntries,
} from "./workspace-explainer-sharing.ts";
import { workspaceFileArchive } from "./workspace-files.ts";
import type { WorkspaceStoreBindings } from "./workspace-store-wiring.ts";

export abstract class WorkspaceStoreWithExplainers extends DurableObject<WorkspaceStoreBindings> {
  abstract readonly admitWork: <T>(run: () => Promise<T>, method: string) => Promise<T>;
  protected abstract readonly kernel: WorkspaceStoreKernel;
  protected abstract readonly store: SqliteStore;
  protected abstract ensureReady(
    workspaceId: string,
    expectedRosterVersion?: number,
  ): Promise<void>;
  private copyWrites: Promise<unknown> = Promise.resolve();

  protected exclusiveExplainerStorage<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.copyWrites.then(operation);
    this.copyWrites = next.catch(() => undefined);
    return next;
  }

  @fenced
  async projectExplainerShare(
    authorId: string,
    projection: ExplainerShareProjection,
  ): Promise<void> {
    await this.ensureReady(projection.workspaceId);
    await projectWorkspaceExplainerShare(this.kernel, authorId, projection);
  }

  @fenced
  async retainExplainer(authorId: string, copy: ExplainerWorkspaceCopy): Promise<void> {
    await this.exclusiveExplainerStorage(async () => {
      const exists = await this.env.DB.prepare("SELECT id FROM workspaces WHERE id = ?")
        .bind(copy.workspaceId)
        .first();
      if (!exists) return;
      await this.ensureReady(copy.workspaceId);
      await retainWorkspaceExplainer(
        this.kernel,
        this.env.EXPLAINER_CONTENT,
        authorId,
        copy,
        workspaceFileArchive(this.env),
      );
    });
  }

  @fenced
  async changeExplainerCopy(input: {
    workspaceId: string;
    accountId: string;
    entryId: string;
    rosterVersion: number;
    change: { projectId: string | null } | { remove: true };
  }): Promise<boolean> {
    const { workspaceId, accountId, entryId, rosterVersion, change } = input;
    await this.ensureReady(workspaceId, rosterVersion);
    return changeRetainedExplainer(this.kernel, accountId, entryId, change);
  }

  @fenced
  async explainerCopyObject(input: {
    workspaceId: string;
    accountId: string;
    entryId: string;
    rosterVersion: number;
    version: number;
    width?: ExplainerThumbnailWidth;
  }) {
    const { workspaceId, accountId, entryId, rosterVersion, version, width } = input;
    await this.ensureReady(workspaceId, rosterVersion);
    return readRetainedExplainerObject(
      this.kernel,
      this.store,
      this.env.EXPLAINER_CONTENT,
      workspaceId,
      accountId,
      entryId,
      version,
      width,
    );
  }

  @fenced
  async searchExplainerCopies(
    workspaceId: string,
    accountId: string,
    rosterVersion: number,
    query: string,
  ) {
    await this.ensureReady(workspaceId, rosterVersion);
    return this.kernel.getMemberRole(accountId)
      ? searchRetainedExplainers(this.store, workspaceId, query)
      : [];
  }

  @fenced
  async explainerCopyBytes(workspaceId: string, accountId: string, rosterVersion: number) {
    await this.ensureReady(workspaceId, rosterVersion);
    const owner = await this.env.DB.prepare(
      "SELECT id FROM workspaces WHERE id = ? AND owner_account_id = ?",
    )
      .bind(workspaceId, accountId)
      .first();
    return owner ? retainedExplainerBytes(this.store) : 0;
  }

  @fenced
  async explainerComments(input: WorkspaceExplainerCommentAccess) {
    await this.ensureReady(input.workspaceId, input.rosterVersion);
    return accessWorkspaceExplainerComments(this.kernel, this.store, input);
  }

  @fenced
  async markExplainerCommentsAddressed(input: {
    workspaceId: string;
    entryId: string;
    authorId: string;
    threadIds: readonly string[];
    version: number;
  }): Promise<boolean> {
    await this.ensureReady(input.workspaceId);
    let updated = false;
    await this.kernel.writeSystemContent((context) => {
      const [entry] = readWorkspaceExplainerEntries(context.tx, input.entryId);
      if (
        !entry ||
        entry.authorId !== input.authorId ||
        entry.copyState ||
        !this.kernel.getMemberRole(input.authorId)
      )
        return;
      updated = markWorkspaceExplainerCommentsAddressed(
        context.tx,
        input.entryId,
        input.threadIds,
        input.version,
      );
      if (updated) emitWorkspaceExplainerDiscussionChange(context, entry);
    });
    return updated;
  }

  /** Query member role and canonical key for peer DOs (e.g. `CollabRoom` in SIGO-651). */
}
