import { COMMENT_UPDATES_COLLECTION, subjectUpdateSchema } from "@sigo/comments/contract";
import type { SyncContractStep } from "@sigo/workspaces/server";

// v5 signals mentions only. A handover is ordinary owner news in that contract.
const update = {
  id: "task:task",
  subject: { kind: "task", id: "task" },
  at: 1,
  firstCommentId: null,
  through: 1,
};
const actor = { actorId: "ada", actorName: "Ada", via: null };

export const WAITING_STEP: SyncContractStep = {
  from: 5,
  collections: {
    [COMMENT_UPDATES_COLLECTION]: {
      toOlder: (row) => {
        const { waiting, ...rest } = subjectUpdateSchema.parse(row);
        return { ...rest, mentionedAt: waiting?.reason === "mention" ? waiting.since : null };
      },
      examples: [
        { ...update, waiting: null, news: { kind: "status", ...actor } },
        {
          ...update,
          waiting: { reason: "assignment", since: 1 },
          news: { kind: "owner", ...actor },
        },
        {
          ...update,
          waiting: { reason: "mention", since: 1 },
          news: { kind: "comment", ...actor, commentId: "why", excerpt: "Why?" },
        },
      ],
    },
  },
  mutations: {},
};
