import { useStore } from "@sigo/state/react";
import { GET_TASK_CONTEXT_QUERY, taskContextSchema } from "@sigo/tasks/task-context";
import { workspaceErrorCode, workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useQuery, useQueryClient, onlineManager } from "@tanstack/react-query";
import { addNotificationReceivedListener } from "expo-notifications";
import { useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  Text,
  View,
  type ScrollViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { decodePush } from "../push-notifications.ts";
import { Button, IconButton, useCopy } from "../ui/index.ts";
import { TaskOpenError } from "./task-open-error.tsx";
import { needsUpdate, workspaceClient, type TaskOutbox } from "./task-outbox.ts";
import { markTaskRead } from "./task-read.ts";
import { Reply } from "./task-reply.tsx";
import { readTask, restore, saveTask } from "./task-storage.ts";
import type { TaskTarget } from "./task-waiting.ts";
import { mobileWorkspacesApi } from "./workspaces-api.ts";

type Target = TaskTarget;

function visibleText(markdown: string) {
  return markdown.replace(/\[([^\]\n]+)\]\(sigo:\/\/[^)]+\)/g, "$1");
}

function useTask(
  service: URL,
  target: Target,
  active: boolean,
  visible: ReadonlySet<string | null>,
  outbox: TaskOutbox,
) {
  const cache = useQueryClient();
  const [refused, setRefused] = useState(false);
  const { workspaceId, taskId } = target;
  const { scope, entries } = useStore(outbox.store, (value) => value);
  const drafts = [...entries.values()].filter(
    ({ thread }) => thread.taskId === taskId && thread.workspaceId === workspaceId,
  );
  const paused = drafts.some(({ reply }) => reply.pending?.paused);
  const saved = useQuery({
    queryKey: ["task-snapshot", scope?.session, service.origin, workspaceId, taskId],
    enabled: !!scope,
    networkMode: "always",
    gcTime: 0,
    retry: false,
    queryFn: async () => (scope && (await readTask(scope, target))) ?? null,
  });
  const query = useQuery({
    queryKey: [
      "task-detail",
      service.origin,
      workspaceId,
      taskId,
      target.commentId,
      scope?.session,
    ],
    enabled: active && !!scope && !refused && !paused,
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) => (needsUpdate(state.error) ? false : 15_000),
    queryFn: async () => {
      const { result } = await workspaceClient(service, workspaceId, scope?.session ?? "").query({
        type: GET_TASK_CONTEXT_QUERY,
        payload: { taskId },
      });
      const context = taskContextSchema.nullable().parse(result);
      if (scope && outbox.store.getState().scope === scope)
        void saveTask(scope, target, context).catch(() => undefined);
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
    if (removed && scope) void saveTask(scope, target, null).catch(() => undefined);
  }, [removed, scope, target]);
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
            task.taskId === taskId
          )
            void refetch();
        })
        .catch(() => undefined);
    });
    return () => {
      current = false;
      sub.remove();
    };
  }, [active, service, workspaceId, taskId, refetch, updateRequired]);
  const unread =
    query.isFetchedAfterMount && !offline && query.isSuccess ? query.data?.unread : undefined;
  const unseen = unread?.comments.findIndex(({ id }) => !visible.has(id));
  // The heading can settle an assignment before the first unread comment comes into view.
  const through =
    unseen === undefined || unseen === -1
      ? unread?.through
      : unseen === 0 && visible.has(null)
        ? (unread?.comments[0]?.through ?? 1) - 1
        : unread?.comments[unseen - 1]?.through;
  useEffect(() => {
    if (!scope || !active || updateRequired || !through || !visible.size) return;
    const http = workspaceClient(service, workspaceId, scope.session);
    const controller = new AbortController();
    void markTaskRead(http, service, workspaceId, taskId, through, controller.signal)
      .then(() => cache.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(service.origin) }))
      .catch((error: unknown) => {
        if (needsUpdate(error)) setRefused(true);
      });
    return () => controller.abort();
  }, [active, through, taskId, workspaceId, service, cache, visible.size, updateRequired, scope]);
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

export function TaskDetail({
  service,
  target,
  active,
  onClose,
  outbox,
}: {
  service: URL;
  target: Target;
  active: boolean;
  onClose: () => void;
  outbox: TaskOutbox;
}) {
  const [visible, setVisible] = useState<ReadonlySet<string | null>>(() => new Set());
  const { query, context, offline, stale, savedAt, removed, drafts, members, updateRequired } =
    useTask(service, target, active, visible, outbox);
  const positions = useRef(new Map<string | null, { y: number; height: number }>());
  const viewport = useRef({ y: 0, height: 0 });
  function updateVisible() {
    if (!active) return;
    const { y, height } = viewport.current;
    if (!height) return;
    const seen = new Set<string | null>();
    for (const [id, layout] of positions.current) {
      if (layout.y < y + height && layout.y + layout.height > y) seen.add(id);
    }
    setVisible(seen);
  }
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollViewInstance>(null);
  const positioned = useRef(false);
  const task = context?.task;
  const thread = context?.commentThreads.find(({ comments }) =>
    comments.some(({ id }) => id === target.commentId),
  );
  const starting = target.commentId === null;
  const deleted =
    !starting &&
    !!context &&
    !stale &&
    (!thread ||
      thread.comments.some(({ id, deletedAt }) => id === target.commentId && deletedAt !== null));
  const unavailable = removed || !context || deleted || (!starting && !thread);
  const threadId = thread?.id ?? null;
  const copy = useCopy();
  const unsent = drafts
    .filter(({ thread: item }) => !deleted || !thread || item.threadId === thread.id)
    .map(({ reply }) => restore(reply, "").draft.text)
    .filter(Boolean)
    .join("\n\n");
  const owner = task?.assignee;
  const author = members.find(({ you }) => you)?.name;
  const assignee =
    owner?.kind === "member"
      ? members.find(({ accountId }) => accountId === owner.accountId)?.name
      : undefined;
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior="padding"
        className="flex-1 bg-surface-ground"
        style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      >
        <View className="flex-row items-center gap-3 px-4 py-2">
          {Platform.OS === "android" ? (
            <IconButton
              testID="close-task"
              name="arrow-back"
              accessibilityLabel="Back"
              size={48}
              tone="strong"
              onPress={onClose}
            />
          ) : (
            <Button testID="close-task" variant="secondary" onPress={onClose}>
              Close
            </Button>
          )}
          <Text className="text-body font-semibold text-fg">
            {task?.identifier ?? target.title}
          </Text>
        </View>
        <ScrollView
          ref={scroll}
          className="flex-1 px-5"
          keyboardShouldPersistTaps="handled"
          testID="task-scroll"
          scrollEventThrottle={16}
          onLayout={({ nativeEvent }) => {
            viewport.current.height = nativeEvent.layout.height;
            updateVisible();
          }}
          onScroll={({ nativeEvent }) => {
            viewport.current.y = nativeEvent.contentOffset.y;
            updateVisible();
          }}
        >
          {stale && savedAt && (
            <Text className="text-callout text-fg-muted">
              Offline · Last read {new Date(savedAt).toLocaleString()}
            </Text>
          )}
          {task && (
            <View
              className="gap-3 py-2"
              testID="task-heading"
              onLayout={({ nativeEvent }) => {
                if (!starting) return;
                positions.current.set(null, nativeEvent.layout);
                updateVisible();
              }}
            >
              <Text accessibilityRole="header" className="text-headline font-bold text-fg">
                {task.title}
              </Text>
              <Text className="text-callout text-fg-muted">
                {[context.status?.name, assignee ?? (owner ? "" : "Unassigned")]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              <Text className="text-body text-fg">{visibleText(task.descriptionMarkdown)}</Text>
            </View>
          )}
          {!thread && !(starting && task) && (
            <View className="gap-2 border-l-2 border-accent pl-3">
              {task && <Text className="text-body font-semibold text-fg">{target.title}</Text>}
              <Text className="text-body text-fg">{target.message}</Text>
            </View>
          )}
          {context?.commentThreads.flatMap((discussion) =>
            discussion.comments.map((comment, index) => {
              const selected = comment.id === target.commentId;
              return (
                <View
                  key={comment.id}
                  className={index ? "ml-5 pb-5" : "border-t border-line py-5"}
                  testID={selected ? "mentioned-comment" : "comment-" + comment.id}
                  onLayout={({ nativeEvent }) => {
                    const layout = nativeEvent.layout;
                    positions.current.set(comment.id, layout);
                    if (selected && !positioned.current) {
                      positioned.current = true;
                      scroll.current?.scrollTo({ y: layout.y, animated: false });
                    }
                    updateVisible();
                  }}
                >
                  <View className={selected ? "border-l-2 border-accent pl-3" : ""}>
                    <Text className="text-body font-semibold text-fg">
                      {comment.authorName}
                      {comment.via && " via " + comment.via}
                    </Text>
                    <Text className="mt-1 text-body text-fg">
                      {comment.body
                        ? visibleText(comment.body)
                        : selected
                          ? "This comment was deleted."
                          : "Comment deleted"}
                    </Text>
                  </View>
                </View>
              );
            }),
          )}
          {!updateRequired &&
            !unavailable &&
            drafts.map(({ reply, thread: item, sending }) =>
              item.threadId === threadId && reply.pending ? (
                <View key={reply.pending.id} className="ml-5 pb-5">
                  <Text className="text-body font-semibold text-fg">
                    {author}
                    <Text className="text-callout text-fg-muted">
                      {author && " "}
                      {sending ? "Sending" : "Sends when you are online"}
                    </Text>
                  </Text>
                  <Text className="mt-1 text-body text-fg">{reply.pending.draft.text}</Text>
                </View>
              ) : null,
            )}
          {query.isPending && !offline && !context && (
            <Text className="mt-4 text-body text-fg-muted">Loading Task...</Text>
          )}
          {(updateRequired || (offline && !context && !removed)) && (
            <TaskOpenError updateRequired={updateRequired} retry={() => void query.refetch()} />
          )}
          {(removed || context === null || (deleted && !thread)) && !updateRequired && (
            <Text accessibilityRole="alert" className="text-body text-fg">
              {removed
                ? "You are no longer a member of this Workspace."
                : deleted
                  ? "This comment was deleted."
                  : "This Task was deleted."}
            </Text>
          )}
          {unavailable && !!unsent && (
            <View className="gap-3 py-4">
              <Text selectable className="text-body text-fg">
                {unsent}
              </Text>
              <Button testID="copy-reply" variant="secondary" onPress={() => copy.copy(unsent)}>
                {copy.isCopied(unsent)
                  ? "Copied"
                  : copy.error === unsent
                    ? "Could not copy"
                    : "Copy text"}
              </Button>
            </View>
          )}
        </ScrollView>
        {!unavailable && (
          <Reply
            outbox={outbox}
            thread={{ workspaceId: target.workspaceId, taskId: target.taskId, threadId }}
            members={members}
            updateRequired={updateRequired}
          />
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}
