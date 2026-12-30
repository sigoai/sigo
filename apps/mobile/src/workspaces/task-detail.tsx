import type { CommentSubject } from "@sigo/comments/contract";
import { useRef, useState } from "react";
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

import { Button, IconButton, Skeleton, SkeletonList, useCopy } from "../ui/index.ts";
import { CommentBody } from "./comment-body.tsx";
import { DocumentHeader } from "./document-header.tsx";
import { LarkAccessNotice } from "./lark-access.tsx";
import { TaskOpenError } from "./task-open-error.tsx";
import type { TaskOutbox } from "./task-outbox.ts";
import { Reply } from "./task-reply.tsx";
import { restore } from "./task-storage.ts";
import type { TaskTarget } from "./task-waiting.ts";
import { useDiscussion } from "./use-discussion.ts";

const BONES = ["w-[56%]", "w-[92%]", "w-[84%]", "w-[90%]", "w-[48%]"] as const;

type Target = TaskTarget;

function visibleText(markdown: string) {
  return markdown.replace(/\[([^\]\n]+)\]\(sigo:\/\/[^)]+\)/g, "$1");
}

export function TaskDetail({
  service,
  target,
  subject,
  active,
  onClose,
  outbox,
}: {
  service: URL;
  target: Target;
  subject: CommentSubject;
  active: boolean;
  onClose: () => void;
  outbox: TaskOutbox;
}) {
  const [visible, setVisible] = useState<ReadonlySet<string | null>>(() => new Set());
  const {
    scope,
    query,
    context,
    offline,
    stale,
    savedAt,
    removed,
    restricted,
    verification,
    drafts,
    members,
    updateRequired,
  } = useDiscussion(service, target, subject, active, visible, outbox);
  const positions = useRef(new Map<string | null, { y: number; height: number }>());
  const viewport = useRef({ y: 0, height: 0 });
  function updateVisible() {
    if (!active) return;
    const { y, height } = viewport.current;
    if (!height) return;
    const seen = new Set<string | null>();
    for (const [id, layout] of positions.current) {
      // A mention opens at its comment. Wait for the first scroll before counting the heading.
      if (id === null && !starting && !positioned.current) continue;
      if (layout.y < y + height && layout.y + layout.height > y) seen.add(id);
    }
    setVisible(seen);
  }
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollViewInstance>(null);
  const positioned = useRef(false);
  const task = context && "task" in context ? context.task : undefined;
  const document = context && "document" in context ? context : undefined;
  const kind = subject.kind === "document" ? "Document" : "Task";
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
          <Text className="min-w-0 flex-1 text-body font-semibold text-fg">
            {restricted ? kind : (task?.identifier ?? (document ? "Document" : target.title))}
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
          {document && <DocumentHeader context={document} />}
          {task && context && "task" in context && (
            <View
              className="gap-3 py-2"
              testID="task-heading"
              onLayout={({ nativeEvent }) => {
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
              {(task || document) && (
                <Text className="text-body font-semibold text-fg">{target.title}</Text>
              )}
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
                      viewport.current.y = layout.y;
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
                    {comment.body ? (
                      <CommentBody
                        body={comment.body}
                        workspaceId={target.workspaceId}
                        scope={scope}
                      />
                    ) : (
                      <Text className="mt-1 text-body text-fg">
                        {selected ? "This comment was deleted." : "Comment deleted"}
                      </Text>
                    )}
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
          {restricted && (
            <LarkAccessNotice
              service={service}
              workspaceId={target.workspaceId}
              item={verification}
              onVerified={() => {
                outbox.restoreAccess(target.workspaceId);
                void query.refetch();
              }}
            />
          )}
          {query.isPending && !offline && !context && !restricted && (
            <SkeletonList
              count={BONES.length}
              accessibilityLabel={`Loading ${kind}`}
              className="mt-4 gap-[14px]"
              renderItem={({ index }) => (
                <Skeleton className={`h-[14px] rounded-[7px] ${BONES[index]}`} />
              )}
            />
          )}
          {!restricted && (updateRequired || (offline && !context && !removed)) && (
            <TaskOpenError
              kind={kind}
              updateRequired={updateRequired}
              retry={() => void query.refetch()}
            />
          )}
          {!restricted &&
            (removed || context === null || (deleted && !thread)) &&
            !updateRequired && (
              <Text accessibilityRole="alert" className="text-body text-fg">
                {removed
                  ? subject.kind === "document"
                    ? "You no longer have access to this Document."
                    : "You are no longer a member of this Workspace."
                  : deleted
                    ? "This comment was deleted."
                    : "This " + kind + " was deleted."}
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
            thread={{ workspaceId: target.workspaceId, subject, threadId }}
            members={members}
            updateRequired={updateRequired}
          />
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}
