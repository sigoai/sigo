import {
  GET_DOCUMENT_THREAD_QUERY,
  documentThreadSchema,
  subjectKey,
  type CommentSubject,
} from "@sigo/comments/contract";
import { useStore } from "@sigo/state/react";
import { GET_TASK_CONTEXT_QUERY, taskContextSchema } from "@sigo/tasks/task-context";
import { workspaceErrorCode, workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useQuery, useQueryClient, onlineManager } from "@tanstack/react-query";
import { addNotificationReceivedListener } from "expo-notifications";
import { useEffect, useState } from "react";

import type { PushInbox } from "../app-signals.ts";
import { decodePush } from "../push-notifications.ts";
import { needsUpdate, workspaceClient, type TaskOutbox } from "./task-outbox.ts";
import { markTaskRead } from "./task-read.ts";
import { readTask, saveTask } from "./task-storage.ts";
import { mobileWorkspacesApi } from "./workspaces-api.ts";

type Target = NonNullable<PushInbox["task"]>;

export function useDiscussion(
  service: URL,
  target: Target,
  subject: CommentSubject,
  active: boolean,
  visible: ReadonlySet<string | null>,
  outbox: TaskOutbox,
) {
  const cache = useQueryClient();
  const [refused, setRefused] = useState(false);
  const { workspaceId, commentId } = target;
  const key = subjectKey(subject);
  const snapshot = { workspaceId, subject, commentId };
  const { scope, entries } = useStore(outbox.store, (value) => value);
  const drafts = [...entries.values()].filter(
    ({ thread }) => subjectKey(thread.subject) === key && thread.workspaceId === workspaceId,
  );
  const paused = drafts.some(({ reply }) => reply.pending?.paused);
  const saved = useQuery({
    queryKey: [
      "task-snapshot",
      scope?.session,
      service.origin,
      workspaceId,
      key,
      subject.kind === "document" ? commentId : null,
    ],
    enabled: !!scope,
    networkMode: "always",
    gcTime: 0,
    retry: false,
    queryFn: async () => (scope && (await readTask(scope, snapshot))) ?? null,
  });
  const query = useQuery({
    queryKey: ["task-detail", service.origin, workspaceId, key, target.commentId, scope?.session],
    enabled: active && !!scope && !refused && !paused,
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) => (needsUpdate(state.error) ? false : 15_000),
    queryFn: async () => {
      const http = workspaceClient(service, workspaceId, scope?.session ?? "");
      const { result } = await http.query(
        subject.kind === "document"
          ? { type: GET_DOCUMENT_THREAD_QUERY, payload: { documentId: subject.id, commentId } }
          : { type: GET_TASK_CONTEXT_QUERY, payload: { taskId: subject.id } },
      );
      const context =
        subject.kind === "document"
          ? documentThreadSchema.nullable().parse(result)
          : taskContextSchema.nullable().parse(result);
      if (scope && outbox.store.getState().scope === scope)
        void saveTask(scope, snapshot, context).catch(() => undefined);
      return context;
    },
  });
  const members = useQuery({
    queryKey: workspacesQueryKeys.members(service.origin, workspaceId),
    queryFn: () => mobileWorkspacesApi(service).client.members.list({ id: workspaceId }),
    enabled: active,
    retry: false,
  });
  const updateRequired = paused || refused || needsUpdate(query.error);
  useEffect(() => {
    if (updateRequired) outbox.pause(workspaceId);
  }, [updateRequired, workspaceId, outbox]);
  const removed =
    workspaceErrorCode(query.error) === "NOT_FOUND" ||
    workspaceErrorCode(query.error) === "FORBIDDEN";
  const offline = !onlineManager.isOnline() || (query.isError && !removed && !updateRequired);
  useEffect(() => {
    if (removed && scope)
      void saveTask(scope, { workspaceId, subject, commentId }, null).catch(() => undefined);
  }, [removed, scope, workspaceId, subject, commentId]);
  const context = removed ? null : query.data === undefined ? saved.data?.context : query.data;
  const stale = offline && !!context;
  const savedAt = query.data ? query.dataUpdatedAt : saved.data?.saved;
  const { refetch } = query;
  useEffect(() => {
    if (!active || updateRequired) return;
    let current = true;
    const sub = addNotificationReceivedListener(({ request }) => {
      void decodePush(request.content.data)
        .then(({ task }) => {
          if (
            current &&
            task?.service === service.origin &&
            task.workspaceId === workspaceId &&
            (subject.kind === "document" ? task.documentId : task.taskId) === subject.id
          )
            void refetch();
        })
        .catch(() => undefined);
    });
    return () => {
      current = false;
      sub.remove();
    };
  }, [active, service, workspaceId, subject, refetch, updateRequired]);
  const unread =
    query.isFetchedAfterMount && !offline && query.isSuccess ? query.data?.unread : undefined;
  const unseen = unread?.comments.findIndex(({ id }) => !visible.has(id));
  const through =
    unseen === undefined || unseen === -1
      ? unread?.through
      : unseen === 0 && visible.has(null)
        ? (unread?.comments[0]?.through ?? 1) - 1
        : unread?.comments[unseen - 1]?.through;
  // A mention can be below an unseen earlier reply. Read the visible comments independently.
  useEffect(() => {
    const shown =
      subject.kind === "document"
        ? unread?.comments.filter(({ id }) => visible.has(id))
        : undefined;
    const boundary = shown ? shown.at(-1)?.through : through;
    if (!scope || !active || updateRequired || !boundary || !visible.size) return;
    const http = workspaceClient(service, workspaceId, scope.session);
    const controller = new AbortController();
    void markTaskRead(
      http,
      service,
      workspaceId,
      subject,
      shown?.map(({ id }) => id),
      boundary,
      controller.signal,
    )
      .then(() => cache.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(service.origin) }))
      .catch((error: unknown) => {
        if (needsUpdate(error)) setRefused(true);
      });
    return () => controller.abort();
  }, [
    active,
    through,
    unread,
    subject,
    workspaceId,
    service,
    cache,
    visible,
    updateRequired,
    scope,
  ]);
  return {
    query,
    context,
    offline,
    stale,
    savedAt,
    removed,
    drafts,
    members: members.data ?? [],
    updateRequired,
  };
}
