import type {
  ExplainerCommentAnswerAttribution,
  FollowUpCommentQuote,
} from "@sigo/explainers/contract";
import type { ExplainerContent } from "@sigo/explainers/server";
import { listMemberWorkspaceRosters } from "@sigo/workspaces/server";

import { openDatabase } from "./database.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

export function privateExplainerContent(bucket: R2Bucket): ExplainerContent {
  return {
    async put(key, html) {
      const result = await bucket.put(key, html, { onlyIf: { etagDoesNotMatch: "*" } });
      if (!result) throw new Error("An Explainer version object already exists");
    },
    async get(key) {
      return (await bucket.get(key))?.text();
    },
    async getThumbnail(key) {
      return (await bucket.get(key))?.arrayBuffer();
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

export async function deliverFollowUpCommentReply(
  env: { DB: D1Database; WORKSPACE_STORE: DurableObjectNamespace<WorkspaceStore> },
  accountId: string,
  request: {
    workspaceId: string;
    entryId: string;
    threadId: string;
    replyId: string;
    text: string;
    answeredBy: ExplainerCommentAnswerAttribution;
  },
): Promise<"updated" | "unchanged" | "missing" | "forbidden" | "conflict" | "unavailable"> {
  const roster = (await listMemberWorkspaceRosters(openDatabase(env.DB), accountId)).find(
    ({ id }) => id === request.workspaceId,
  );
  if (!roster) return "missing";
  const result = await env.WORKSPACE_STORE.getByName(request.workspaceId).explainerComments({
    workspaceId: request.workspaceId,
    entryId: request.entryId,
    accountId,
    rosterVersion: roster.rosterVersion,
    write: {
      authorId: accountId,
      command: {
        kind: "reply",
        id: request.replyId,
        threadId: request.threadId,
        text: request.text,
        answeredBy: request.answeredBy,
      },
    },
  });
  if (!result || typeof result !== "string") return "missing";
  return result;
}

export async function notifyAddressedComments(
  workspaceStore: DurableObjectNamespace<WorkspaceStore>,
  authorId: string,
  activeShare: (id: string, workspaceId: string, entryId: string) => boolean,
  input: { id: string; version: number; commentQuotes: FollowUpCommentQuote[] },
): Promise<void> {
  const grouped = new Map<string, { workspaceId: string; entryId: string; threadIds: string[] }>();
  for (const quote of input.commentQuotes) {
    if (!activeShare(input.id, quote.workspaceId, quote.entryId)) continue;
    const key = `${quote.workspaceId}:${quote.entryId}`;
    const existing = grouped.get(key);
    if (existing) existing.threadIds.push(quote.threadId);
    else
      grouped.set(key, {
        workspaceId: quote.workspaceId,
        entryId: quote.entryId,
        threadIds: [quote.threadId],
      });
  }
  for (const group of grouped.values()) {
    await workspaceStore.getByName(group.workspaceId).markExplainerCommentsAddressed({
      workspaceId: group.workspaceId,
      entryId: group.entryId,
      authorId,
      threadIds: group.threadIds,
      version: input.version,
    });
  }
}
