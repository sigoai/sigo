import { pushContentSchema } from "@sigo/notifications/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "test-renderer";
import { expect, vi } from "vitest";

import { useTaskPush } from "../mobile-push.ts";
import { TaskSession } from "../task-session.tsx";

export const target = {
  workspaceId: "payments",
  taskId: "task",
  commentId: "mention",
  reason: "mention",
  service: "https://sigo.example",
  title: "Bea in PAY-1",
  message: "@Ada Check this",
};
export function Page({ commentId = target.commentId }: { commentId?: string | null }) {
  const service = new URL(target.service);
  return (
    <TaskSession
      service={service}
      target={{
        ...target,
        commentId,
        ...(commentId === null && {
          reason: "assignment",
          title: "Bea gave you PAY-1",
          message: "Pay suppliers",
        }),
      }}
      active
      onClose={() => undefined}
    />
  );
}

export const subject = { kind: "task", id: "task" };
export const result = {
  task: {
    id: "task",
    identifier: "PAY-1",
    title: "Pay suppliers",
    number: 1,
    statusId: "todo",
    priority: "none",
    assignee: { kind: "member", accountId: "bea" },
    dueDate: null,
    descriptionMarkdown: "Check payments",
    descriptionSource: "markdown",
    projectId: null,
    outcomeId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "a",
    createdBy: "bea",
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    deletedBy: null,
  },
  status: null,
  contentTrust: "untrusted",
  project: null,
  unread: {
    firstCommentId: "mention",
    through: 9,
    comments: [
      { id: "mention", through: 8 },
      { id: "later", through: 9 },
    ],
  },
  commentThreads: [
    {
      id: "thread",
      subject,
      resolution: null,
      comments: [
        {
          id: "mention",
          subject,
          threadId: "thread",
          authorId: "bea",
          authorName: "Bea",
          body: "[@Ada](sigo://member/ada) Check this",
          via: null,
          createdAt: 1,
          editedAt: null,
          deletedAt: null,
          deletedBy: null,
        },
        {
          id: "later",
          subject,
          threadId: "thread",
          authorId: "bea",
          authorName: "Bea",
          body: "[@Ada](sigo://member/ada) Check this",
          via: null,
          createdAt: 1,
          editedAt: null,
          deletedAt: null,
          deletedBy: null,
        },
      ],
    },
  ],
};

export const documentTarget = {
  ...target,
  taskId: null,
  documentId: "01989fac-12ab-7abc-8def-1234567890ab",
  commentId: "later",
  title: "Bea in Payment terms",
};
export const documentSubject = { kind: "document", id: documentTarget.documentId };
const documentThreads = structuredClone(result.commentThreads);
for (const thread of documentThreads) {
  thread.subject = documentSubject;
  for (const comment of thread.comments) {
    comment.subject = documentSubject;
    if (comment.id === "mention") comment.body = "Can we shorten this?";
  }
}
export const documentResult = {
  document: { id: documentTarget.documentId, title: "Payment terms" },
  anchor: { quote: "Within 30 days", state: "text_removed" },
  commentThreads: documentThreads,
  unread: {
    firstCommentId: "mention",
    through: 9,
    comments: [
      { id: "mention", through: 8 },
      { id: "later", through: 9 },
    ],
  },
};

export function DocumentNotification() {
  const service = new URL(documentTarget.service);
  const route = useTaskPush(service, true);
  const content = pushContentSchema.parse({
    title: documentTarget.title,
    message: documentTarget.message,
    workspace: documentTarget,
    deliveryId: crypto.randomUUID(),
    state: "blocked",
    thread: "thread",
    tail: [],
  });
  return (
    <>
      {createElement("Button", {
        testID: "tap-document",
        onPress: () =>
          route.open(
            {
              service,
              task: { ...documentTarget, ...content.workspace },
            },
            service,
            () => false,
          ),
      })}
      {route.page()}
    </>
  );
}

export function taskPage(commentId: string | null = target.commentId, document = false) {
  const root = createRoot();
  const client = createTestQueryClient();
  const byId = (id: string) => root.container.queryAll((node) => node.props.testID === id)[0];
  const text = () =>
    root.container
      .queryAll((node) => node.type === "Text")
      .flatMap((node) => node.children)
      .join(" ");
  return {
    byId,
    text,
    nodes: root.container,
    async open() {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            {document ? <DocumentNotification /> : <Page commentId={commentId} />}
          </QueryClientProvider>,
        ),
      );
      if (document) await act(async () => byId("tap-document")?.props.onPress());
    },
    close() {
      act(() => root.unmount());
      client.clear();
    },
    async send(value: string) {
      await vi.waitFor(() => expect(byId("reply-input")?.props.editable).toBe(true));
      act(() => byId("reply-input")?.props.onChangeText(value));
      await act(async () => byId("reply-send")?.props.onPress());
    },
  };
}
