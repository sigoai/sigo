import { expect, it } from "vitest";

import {
  readWorkspaceInboxWaiting,
  workspaceInboxWaitingFields,
  workspaceInboxWaitingSchema,
  type WorkspaceInboxWaiting,
} from "./contract.ts";

const workspace = { id: "ws", name: "Payments", color: "tile-1" } as const;
const shared = { workspace, actorName: "Ada", via: null, at: 1 };
const subject = { kind: "task", id: "task", key: "PAY-1", title: "Pay" } as const;
const mention = {
  ...shared,
  reason: "mention",
  subject,
  commentId: "comment",
  excerpt: "Why?",
  since: 3,
} as const;
const review = {
  ...shared,
  reason: "review",
  subject,
  commentId: null,
  excerpt: "",
  since: 2,
} as const;

it("keeps a review out of the list that installed clients read, and puts it back", () => {
  const other = { ...workspace, id: "two" };
  const groups: WorkspaceInboxWaiting[] = [
    { workspace, total: 60, items: [review, mention] },
    { workspace: other, total: 1, items: [{ ...review, workspace: other }] },
  ];
  const fields = workspaceInboxWaitingFields(groups);
  expect(workspaceInboxWaitingSchema.array().parse(fields.waiting)).toEqual([
    { workspace, total: 59, items: [mention] },
  ]);
  expect(fields.waitingReviews).toHaveLength(2);
  expect(readWorkspaceInboxWaiting(fields)).toEqual(groups);
});

it("still reads a Service that sends only mentions", () => {
  const { reason: _, ...older } = mention;
  expect(readWorkspaceInboxWaiting({ waitingMentions: [older] })).toEqual([
    { workspace, total: 1, items: [mention] },
  ]);
});
