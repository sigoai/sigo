import {
  MARK_UPDATES_READ_MUTATION,
  POST_COMMENT_MUTATION,
  postCommentResultSchema,
} from "@sigo/comments/contract";
import { GET_TASK_CONTEXT_QUERY, taskContextSchema } from "@sigo/tasks/task-context";
import { createWorkspaceHttpClient, SyncUpgradeRequiredError } from "@sigo/workspaces/client";
import { WORKSPACE_SYNC_CONTRACT_VERSION } from "@sigo/workspaces/contract";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { addNotificationReceivedListener } from "expo-notifications";
import { useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  ScrollView,
  Text,
  View,
  type ScrollViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { readBearer } from "../account/account-client.ts";
import type { PushInbox } from "../app-signals.ts";
import { decodePush, readAccountPushDevice } from "../push-notifications.ts";
import { Button, Input } from "../ui/index.ts";
import { dismissReadTask } from "../workspace-notifications.ts";
import { TaskOpenError } from "./task-open-error.tsx";
import { mobileWorkspacesApi } from "./workspaces-api.ts";

type Target = NonNullable<PushInbox["task"]>;
type Client = ReturnType<typeof createWorkspaceHttpClient>;

function visibleText(markdown: string) {
  return markdown.replace(/\[([^\]\n]+)\]\(sigo:\/\/[^)]+\)/g, "$1");
}

function workspaceClient(service: URL, workspaceId: string) {
  return createWorkspaceHttpClient({
    serviceOrigin: service.origin,
    workspaceId,
    getToken: async () => {
      const token = await readBearer(service);
      if (!token) throw new Error("Sign in to open this Task.");
      return token;
    },
  });
}

function needsUpdate(error: unknown) {
  return (
    error instanceof SyncUpgradeRequiredError &&
    (error.requiredVersion === null || error.requiredVersion > WORKSPACE_SYNC_CONTRACT_VERSION)
  );
}

function useTask(service: URL, target: Target, active: boolean, visible: ReadonlySet<string>) {
  const cache = useQueryClient();
  const [refused, setRefused] = useState(false);
  const { workspaceId, taskId } = target;
  const client = workspaceClient(service, workspaceId);
  const query = useQuery({
    queryKey: ["task-detail", service.origin, workspaceId, taskId, target.commentId],
    enabled: active && !refused,
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) => (needsUpdate(state.error) ? false : 15_000),
    queryFn: async () => {
      const { result } = await client.query({
        type: GET_TASK_CONTEXT_QUERY,
        payload: { taskId },
      });
      return taskContextSchema.nullable().parse(result);
    },
  });
  const members = useQuery({
    queryKey: workspacesQueryKeys.members(service.origin, workspaceId),
    queryFn: () => mobileWorkspacesApi(service).client.members.list({ id: workspaceId }),
    enabled: active,
    retry: false,
  });
  const updateRequired = refused || needsUpdate(query.error);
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
  const unread = query.isFetchedAfterMount ? query.data?.unread : undefined;
  const unseen = unread?.comments.findIndex(({ id }) => !visible.has(id));
  const through =
    unseen === undefined || unseen === -1 ? unread?.through : unread?.comments[unseen - 1]?.through;
  useEffect(() => {
    if (!active || updateRequired || !through || !visible.size) return;
    const http = workspaceClient(service, workspaceId);
    let current = true;
    void readAccountPushDevice()
      .catch(() => undefined)
      .then(async (deviceId) => {
        if (!current) return;
        await http.mutate({
          type: MARK_UPDATES_READ_MUTATION,
          mutationId: randomUUID(),
          payload: {
            subjects: [{ kind: "task", id: taskId }],
            through,
            ...(deviceId && { deviceId }),
          },
        });
        void dismissReadTask(service, workspaceId, taskId, through).catch(() => undefined);
        await cache.invalidateQueries({ queryKey: workspacesQueryKeys.inbox(service.origin) });
      })
      .catch((error: unknown) => {
        if (needsUpdate(error)) setRefused(true);
      });
    return () => {
      current = false;
    };
  }, [active, through, taskId, workspaceId, service, cache, visible.size, updateRequired]);
  return {
    query,
    client,
    members: members.data ?? [],
    updateRequired,
    onRefused: () => setRefused(true),
  };
}

function Reply({
  client,
  threadId,
  members,
  refresh,
  updateRequired,
  onRefused,
}: {
  client: Client;
  threadId: string;
  members: ReturnType<typeof useTask>["members"];
  refresh: () => void;
  updateRequired: boolean;
  onRefused: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [mentions, setMentions] = useState<{ start: number; label: string; accountId: string }[]>(
    [],
  );
  function changeDraft(next: string) {
    let start = 0;
    while (start < draft.length && draft[start] === next[start]) start++;
    let end = draft.length;
    while (end > start && draft[end - 1] === next[end + next.length - draft.length - 1]) end--;
    setMentions(
      mentions.flatMap((mention) => {
        if (mention.start + mention.label.length <= start) return [mention];
        if (mention.start < end) return [];
        return [{ ...mention, start: mention.start + next.length - draft.length }];
      }),
    );
    setDraft(next);
  }
  const send = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async (reply: { id: string; mutationId: string; body: string; draft: string }) => {
      const { result } = await client.mutate({
        type: POST_COMMENT_MUTATION,
        mutationId: reply.mutationId,
        payload: { id: reply.id, threadId, body: reply.body },
      });
      return postCommentResultSchema.parse(result);
    },
    onError: (error) => {
      if (needsUpdate(error)) onRefused();
    },
    onSuccess: () => {
      setDraft("");
      setMentions([]);
      refresh();
    },
  });
  const term = /(?:^|\s)@([^\s@]*)$/.exec(draft)?.[1];
  const options =
    term === undefined
      ? []
      : members.filter(({ name }) => name.toLowerCase().startsWith(term.toLowerCase())).slice(0, 5);
  function reply() {
    if (updateRequired || !draft.trim() || send.isPending) return;
    if (send.isError && send.variables.draft === draft) {
      send.mutate(send.variables);
      return;
    }
    let body = draft;
    for (const { accountId, label, start } of mentions.toReversed()) {
      const escaped = label.replace(/[\]\\[]/g, "\\$&");
      body =
        body.slice(0, start) +
        "[" +
        escaped +
        "](sigo://member/" +
        encodeURIComponent(accountId) +
        ")" +
        body.slice(start + label.length);
    }
    send.mutate({ id: randomUUID(), mutationId: randomUUID(), body, draft });
  }
  return (
    <View className="gap-2 border-t border-line px-4 py-3">
      {!updateRequired &&
        options.map((member) => (
          <Button
            key={member.accountId}
            variant="secondary"
            onPress={() => {
              const start = draft.lastIndexOf("@");
              const label = "@" + member.name;
              setDraft(draft.slice(0, start) + label + " ");
              setMentions([...mentions, { start, label, accountId: member.accountId }]);
            }}
          >
            {member.name}
            {members.some(
              ({ accountId, name }) => accountId !== member.accountId && name === member.name,
            )
              ? " · " + (member.email ?? member.accountId)
              : ""}
          </Button>
        ))}
      <View className="flex-row items-end gap-3">
        <Input
          testID="reply-input"
          accessibilityLabel="Leave a reply"
          placeholder="Leave a reply..."
          className="max-h-32 min-h-11 flex-1 rounded-full bg-fill-strong px-4 text-body text-fg"
          multiline
          submitBehavior="newline"
          editable={!send.isPending && !updateRequired}
          value={send.isPending ? "" : draft}
          onChangeText={changeDraft}
        />
        <Button
          testID="reply-send"
          variant="secondary"
          disabled={updateRequired || !draft.trim() || send.isPending}
          onPress={reply}
        >
          Reply
        </Button>
      </View>
      {send.isError && !updateRequired && (
        <Text accessibilityRole="alert" className="text-callout text-fg-muted">
          Could not send. Check your connection and try again.
        </Text>
      )}
      {send.isPending && <Text className="text-body text-fg">{draft} Sending</Text>}
    </View>
  );
}

export function TaskDetail({
  service,
  target,
  active,
  onClose,
}: {
  service: URL;
  target: Target;
  active: boolean;
  onClose: () => void;
}) {
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set());
  const { query, client, members, updateRequired, onRefused } = useTask(
    service,
    target,
    active,
    visible,
  );
  const positions = useRef(new Map<string, { y: number; height: number }>());
  const viewport = useRef({ y: 0, height: 0 });
  function updateVisible() {
    if (!active) return;
    const { y, height } = viewport.current;
    if (!height) return;
    const seen = new Set<string>();
    for (const [id, layout] of positions.current) {
      if (layout.y < y + height && layout.y + layout.height > y) seen.add(id);
    }
    setVisible(seen);
  }
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollViewInstance>(null);
  const positioned = useRef(false);
  const context = query.data;
  const task = context?.task;
  const thread = context?.commentThreads.find(({ comments }) =>
    comments.some(({ id }) => id === target.commentId),
  );
  const owner = task?.assignee;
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
          <Button variant="secondary" onPress={onClose}>
            Close
          </Button>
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
          {task && (
            <View className="gap-3 py-2">
              <Text accessibilityRole="header" className="text-headline font-bold text-fg">
                {task.title}
              </Text>
              <Text className="text-callout text-fg-muted">
                {context.status?.name} {assignee ?? (owner ? "" : "Unassigned")}
              </Text>
              <Text className="text-body text-fg">{visibleText(task.descriptionMarkdown)}</Text>
            </View>
          )}
          {!thread && (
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
                      {comment.body ? visibleText(comment.body) : "Comment deleted"}
                    </Text>
                  </View>
                </View>
              );
            }),
          )}
          {query.isPending && <Text className="mt-4 text-body text-fg-muted">Loading Task...</Text>}
          {(updateRequired || query.isError || context === null) && (
            <TaskOpenError updateRequired={updateRequired} retry={() => void query.refetch()} />
          )}
        </ScrollView>
        {thread && (
          <Reply
            client={client}
            threadId={thread.id}
            members={members}
            updateRequired={updateRequired}
            onRefused={onRefused}
            refresh={() => void query.refetch()}
          />
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}
