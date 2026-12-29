import { extractMentionReferences } from "@sigo/collab/schema";
import { z } from "zod";

import type { CommentRow } from "../contract.ts";
import { followSubject } from "./followers.ts";
import type { CommentContext } from "./subject.ts";
// Whom and which Tasks a comment names (ADR-0112, decision 0215). A row stays when an edit takes the name
// out, so that putting it back is no news. A linked Task shows in its Activity where it is mentioned; that
// line is read from here and not stored twice, so it goes and comes back with the comment.

type MentionKind = "member" | "task";

const mentionRowSchema = z.object({
  kind: z.enum(["member", "task"]),
  target_id: z.string(),
  is_current: z.number(),
});

export interface NewCommentMentions {
  /** Members of the Workspace that this comment names for the first time. */
  readonly memberIds: readonly string[];
}

interface Mention {
  readonly kind: MentionKind;
  readonly id: string;
}

function namedIn(ctx: CommentContext, comment: CommentRow): readonly Mention[] {
  // Reading Markdown costs more than the rest of a post, and most comments name nobody.
  if (!comment.body?.includes("sigo://")) return [];
  const named: Mention[] = [];
  for (const { targetKind: kind, targetId: id } of extractMentionReferences(comment.body)) {
    if (kind === "member" && ctx.getMember(id)) named.push({ kind, id });
    if (
      kind === "task" &&
      !(comment.subject.kind === "task" && id === comment.subject.id) &&
      ctx.subjects.taskExists(ctx, id)
    )
      named.push({ kind, id });
  }
  return named;
}

const keyOf = (kind: MentionKind, id: string) => `${kind}:${id}`;

/**
 * Writes down whom and what a posted or edited comment names, and tells what it did not name before.
 * People who are named for the first time follow the Task.
 */
export function recordCommentMentions(
  ctx: CommentContext,
  comment: CommentRow,
): NewCommentMentions {
  const before = new Map(
    ctx.tx
      .all(
        "SELECT kind, target_id, is_current FROM comment_mentions WHERE comment_id = ?",
        comment.id,
      )
      .map((raw) => mentionRowSchema.parse(raw))
      .map((row) => [keyOf(row.kind, row.target_id), row]),
  );
  const named = namedIn(ctx, comment);
  const memberIds: string[] = [];
  for (const { kind, id } of named) {
    const known = before.get(keyOf(kind, id));
    before.delete(keyOf(kind, id));
    if (known?.is_current) continue;
    ctx.tx.run(
      `INSERT INTO comment_mentions (comment_id, kind, target_id, first_at) VALUES (?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET is_current = 1`,
      comment.id,
      kind,
      id,
      ctx.now,
    );
    if (kind === "task") ctx.subjects.announceTask(ctx, id);
    else if (!known) {
      memberIds.push(id);
      followSubject(ctx, comment.subject, id);
    }
  }
  for (const { kind, target_id: id, is_current: isCurrent } of before.values()) {
    if (!isCurrent) continue;
    ctx.tx.run(
      `UPDATE comment_mentions SET is_current = 0
       WHERE comment_id = ? AND kind = ? AND target_id = ?`,
      comment.id,
      kind,
      id,
    );
    if (kind === "task") ctx.subjects.announceTask(ctx, id);
  }
  return { memberIds };
}

/** A comment was deleted or restored, and with it the line in each Task that it links. */
export function announceMentionedTasks(ctx: CommentContext, commentId: string): void {
  const linked = ctx.tx.all(
    `SELECT kind, target_id, is_current FROM comment_mentions
     WHERE comment_id = ? AND kind = 'task' AND is_current = 1`,
    commentId,
  );
  for (const raw of linked) ctx.subjects.announceTask(ctx, mentionRowSchema.parse(raw).target_id);
}
