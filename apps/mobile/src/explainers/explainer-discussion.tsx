import {
  MAX_EXPLAINER_COMMENT_LENGTH,
  type ExplainerCommentCommand,
  type ExplainerCommentThread,
  type FollowUp,
  type SelectionAnchor,
} from "@sigo/explainers/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { Keyboard, Text, TextInput, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Segmented, SheetFooter, SheetHeader, SheetScrollView } from "../ui/index.ts";
import type { useMobileExplainerComments } from "./explainer-comments.ts";
import type { FollowUpComputer } from "./explainer-follow-up-device.ts";
import type { useMobileFollowUps } from "./explainer-follow-ups.ts";

type Tab = "follow-ups" | "comments";

export interface DiscussionSubject {
  tab: Tab;
  anchor?: SelectionAnchor | undefined;
}

export function ExplainerDiscussion({
  subject,
  followUps,
  comments,
  computers,
  version,
  workspace,
  onRetarget,
  openTerminal,
  onAskAboutComment,
}: {
  subject: DiscussionSubject;
  followUps?: ReturnType<typeof useMobileFollowUps> | undefined;
  comments?: ReturnType<typeof useMobileExplainerComments> | undefined;
  computers: FollowUpComputer[];
  version: number;
  workspace: string;
  onRetarget: (item: FollowUp) => void;
  openTerminal?: ((reference: TerminalReference) => void) | undefined;
  onAskAboutComment?: ((thread: ExplainerCommentThread) => void) | undefined;
}) {
  const [tab, setTab] = useState<Tab>(subject.tab);
  const [reply, setReply] = useState<ExplainerCommentThread>();
  const [anchor, setAnchor] = useState(subject.anchor);
  const [draft, setDraft] = useState("");
  const [id, setId] = useState(randomUUID);
  const [error, setError] = useState<string>();
  const colors = useThemeColors();
  const questions = followUps?.list.isSuccess ? followUps.list.data : [];
  const threads = comments?.list.isSuccess ? comments.list.data : [];
  const isComments = tab === "comments" && !!comments;
  const currentError = isComments ? comments.list.isError : followUps?.list.isError;

  async function comment(command: ExplainerCommentCommand) {
    if (!comments) return;
    setError(undefined);
    try {
      await comments.change.mutateAsync(command);
      setDraft("");
      setId(randomUUID());
      setReply(undefined);
      setAnchor(undefined);
      Keyboard.dismiss();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not save the comment.");
    }
  }

  async function withdraw(item: FollowUp) {
    if (!followUps) return;
    setError(undefined);
    try {
      await followUps.change.mutateAsync({ kind: "withdraw", followUp: item });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not withdraw the follow-up.");
    }
  }

  return (
    <>
      <SheetHeader title="Discussion" />
      {followUps && comments && (
        <View className="px-4 pb-2">
          <Segmented
            options={[
              { value: "follow-ups", label: `Follow-ups ${questions.length}` },
              { value: "comments", label: `Comments ${threads.length}` },
            ]}
            value={tab}
            onChange={setTab}
            accessibilityRole="tab"
            accessibilityLabel="Discussion"
          />
        </View>
      )}
      <Text className="px-4 pb-3 text-caption text-fg-muted">
        {isComments ? `Everyone in ${workspace} can read and reply.` : "Only you can see these."}
      </Text>
      <SheetScrollView
        className="flex-1"
        contentContainerClassName="gap-4 px-4 pb-4"
        keyboardShouldPersistTaps="handled"
      >
        {currentError && <Text className="text-body text-danger">Could not load discussion.</Text>}
        {isComments
          ? threads.map((thread) => (
              <CommentThread
                key={thread.id}
                thread={thread}
                version={version}
                onReply={() => {
                  setAnchor(undefined);
                  setReply(thread);
                }}
                onResolve={() => void comment({ kind: "resolve", threadId: thread.id })}
                onAsk={
                  onAskAboutComment && thread.version === version
                    ? () => onAskAboutComment(thread)
                    : undefined
                }
              />
            ))
          : questions.map((item) => (
              <View key={item.followUpId} className="gap-2 rounded-card bg-surface-card p-3">
                <Quote
                  anchor={item.anchor}
                  previous={item.version !== version ? item.version : undefined}
                />
                <Text className="text-body text-fg">{item.question}</Text>
                {item.status === "waiting" ? (
                  <>
                    <Text className="text-caption text-fg-muted">
                      {`Waiting for ${computers.find(({ id }) => id === item.environmentId)?.label ?? "computer"}`}
                    </Text>
                    <View className="flex-row flex-wrap gap-4">
                      <Button
                        variant="ghost"
                        onPress={() => void withdraw(item)}
                        disabled={followUps?.change.isPending === true}
                      >
                        Withdraw
                      </Button>
                      <Button
                        variant="ghost"
                        onPress={() => onRetarget(item)}
                        disabled={followUps?.change.isPending === true}
                      >
                        Choose another computer
                      </Button>
                    </View>
                  </>
                ) : (
                  <FollowUpOutcome
                    item={item}
                    retry={() => onRetarget(item)}
                    openTerminal={openTerminal}
                  />
                )}
                {item.publishedVersion && (
                  <Text className="text-caption text-fg-muted">
                    Updated in v{item.publishedVersion}
                  </Text>
                )}
              </View>
            ))}
        {!currentError && isComments && !threads.length && (
          <Text className="text-body text-fg-muted">No comments yet.</Text>
        )}
        {!currentError && !isComments && !questions.length && (
          <Text className="text-body text-fg-muted">No follow-ups yet.</Text>
        )}
        {error && (
          <Text accessibilityRole="alert" className="py-2 text-body text-danger">
            {error}
          </Text>
        )}
      </SheetScrollView>
      {isComments && (reply || anchor) && (
        <SheetFooter>
          <View className="gap-2 border-t border-line-hair bg-surface-card p-4">
            {anchor && <Quote anchor={anchor} />}
            <View className="flex-row items-end gap-2">
              <TextInput
                accessibilityLabel={reply ? "Reply" : "Your comment"}
                autoFocus={!!reply}
                value={draft}
                onChangeText={setDraft}
                placeholder={reply ? "Reply..." : "Write a comment..."}
                placeholderTextColor={colors.fgMuted}
                className="flex-1 rounded-card bg-fill-regular p-2 text-body text-fg"
                maxLength={MAX_EXPLAINER_COMMENT_LENGTH}
                editable={!comments.change.isPending}
                multiline
              />
              <Button
                accessibilityLabel="Post comment"
                disabled={!draft.trim()}
                loading={comments.change.isPending}
                onPress={() => {
                  const text = draft.trim();
                  if (reply) void comment({ kind: "reply", id, threadId: reply.id, text });
                  else if (anchor) void comment({ kind: "create", id, version, anchor, text });
                }}
              >
                Post
              </Button>
            </View>
          </View>
        </SheetFooter>
      )}
    </>
  );
}

function Quote({ anchor, previous }: { anchor: SelectionAnchor; previous?: number | undefined }) {
  return (
    <Text className="text-caption text-fg-muted">{`\u201c${anchor.quote}\u201d${previous ? ` \u00b7 From v${previous}` : ""}`}</Text>
  );
}

function CommentThread({
  thread,
  version,
  onReply,
  onResolve,
  onAsk,
}: {
  thread: ExplainerCommentThread;
  version: number;
  onReply: () => void;
  onResolve: () => void;
  onAsk?: (() => void) | undefined;
}) {
  return (
    <View className="gap-2 rounded-card bg-surface-card p-3">
      <Quote
        anchor={thread.anchor}
        previous={thread.version !== version ? thread.version : undefined}
      />
      {thread.messages.map((message) => (
        <View key={message.id} className="gap-1">
          <Text className="text-caption font-semibold text-fg-muted">{message.authorName}</Text>
          <Text className="text-body text-fg">{message.text}</Text>
        </View>
      ))}
      <View className="flex-row flex-wrap gap-4">
        {thread.resolvedAt == null ? (
          <Button variant="ghost" onPress={onReply}>
            Reply
          </Button>
        ) : (
          <Text className="text-caption text-fg-muted">Resolved</Text>
        )}
        {thread.canResolve && thread.resolvedAt == null && (
          <Button variant="ghost" onPress={onResolve}>
            Resolve
          </Button>
        )}
        {onAsk && (
          <Button variant="ghost" onPress={onAsk}>
            Ask agent
          </Button>
        )}
      </View>
    </View>
  );
}

function FollowUpOutcome({
  item,
  retry,
  openTerminal,
}: {
  item: FollowUp;
  retry: () => void;
  openTerminal?: ((reference: TerminalReference) => void) | undefined;
}) {
  if (item.status === "answered") {
    return (
      <>
        <Text className="text-caption text-fg-muted">New agent</Text>
        <Text className="text-body text-fg">{item.answer}</Text>
      </>
    );
  }
  if (item.status === "failed") {
    return (
      <>
        <Text className="text-caption text-fg-muted">
          {item.failure === "repository-unavailable"
            ? "The repository is unavailable on this computer."
            : item.failure === "agent-exited"
              ? "The agent stopped before answering."
              : "The computer couldn't deliver this follow-up."}
        </Text>
        <Button variant="ghost" onPress={retry}>
          Try again
        </Button>
      </>
    );
  }
  const terminal = item.terminal;
  return (
    <View className="flex-row items-center gap-2">
      <Text className="text-caption text-fg-muted">
        {item.status === "active" ? "In progress" : "Withdrawn"}
      </Text>
      {item.status === "active" && terminal && openTerminal && (
        <Button
          variant="ghost"
          onPress={() => openTerminal({ environmentId: item.environmentId, ...terminal })}
        >
          Open
        </Button>
      )}
    </View>
  );
}
