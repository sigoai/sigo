import {
  MAX_EXPLAINER_COMMENT_LENGTH,
  type ExplainerCommentAnswerAttribution,
  type ExplainerCommentCommand,
  type ExplainerCommentThread,
  type ExplainerVersion,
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
import { responderLabel } from "./explainer-follow-up-label.ts";
import { FollowUpOutcome } from "./explainer-follow-up-outcome.tsx";
import type { useMobileFollowUps } from "./explainer-follow-ups.ts";

type Tab = "follow-ups" | "comments";

export interface DiscussionSubject {
  tab: Tab;
  anchor?: SelectionAnchor | undefined;
  followUpId?: string | undefined;
}

export function ExplainerDiscussion({
  subject,
  followUps,
  comments,
  computers,
  displayed,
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
  displayed?: ExplainerVersion | undefined;
  version: number;
  workspace: string;
  onRetarget: (item: FollowUp) => void;
  openTerminal?: ((reference: TerminalReference) => void) | undefined;
  onAskAboutComment?: ((threads: ExplainerCommentThread[]) => void) | undefined;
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

  const [followUpReply, setFollowUpReply] = useState<FollowUp>();

  async function replyToFollowUp(item: FollowUp, text: string) {
    if (!followUps) return;
    const computer =
      computers.find(({ id: envId }) => envId === item.environmentId) ??
      computers.find(({ online }) => online) ??
      computers[0];
    if (!computer) {
      setError("No linked computer is available to send your reply.");
      return;
    }
    setError(undefined);
    try {
      await followUps.change.mutateAsync({
        kind: "reply",
        followUp: item,
        reply: text,
        computer,
        ...(displayed && { displayed }),
      });
      setDraft("");
      setFollowUpReply(undefined);
      Keyboard.dismiss();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not send your reply.");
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

  async function postToComment(item: FollowUp, threadId: string) {
    if (!followUps) return;
    setError(undefined);
    try {
      await followUps.postComment.mutateAsync({ followUpId: item.followUpId, threadId });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not post this answer.");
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
                  onAskAboutComment && thread.resolvedAt == null
                    ? () => onAskAboutComment([thread])
                    : undefined
                }
              />
            ))
          : questions.map((item) => (
              <View
                key={item.followUpId}
                className={
                  subject.followUpId === item.followUpId
                    ? "gap-2 rounded-card border border-line-focus bg-surface-card p-3"
                    : "gap-2 rounded-card bg-surface-card p-3"
                }
              >
                {item.kind === "code-check" ? (
                  <Text className="text-caption text-fg-muted">
                    {`Code check · v${item.version}${item.checkedAt !== undefined ? ` · Checked on ${new Date(item.checkedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""}`}
                  </Text>
                ) : (
                  <Quote
                    anchor={item.anchor}
                    previous={item.version !== version ? item.version : undefined}
                  />
                )}
                {item.commentQuotes && item.commentQuotes.length > 0 && (
                  <View className="rounded-inner gap-1 bg-fill-faint p-2">
                    {item.commentQuotes.map((quote) => (
                      <Text key={quote.threadId} className="text-caption text-fg-muted">
                        {`${quote.authorName}: ${quote.messages.map((message) => message.text).join(" / ")}`}
                      </Text>
                    ))}
                  </View>
                )}
                {item.turns?.map((turn) => (
                  <View
                    key={`${item.followUpId}:turn:${turn.createdAt}:${turn.question}`}
                    className="gap-1"
                  >
                    <Text className="text-body text-fg">{turn.question}</Text>
                    <Text className="text-caption text-fg-muted">
                      {responderLabel(turn.responder)}
                    </Text>
                    <Text className="text-body text-fg">{turn.answer}</Text>
                  </View>
                ))}
                <Text className="text-body text-fg">{item.question}</Text>
                {item.status === "waiting" ? (
                  <>
                    <Text className="text-caption text-fg-muted">
                      {`Waiting for ${computers.find(({ id }) => id === item.environmentId)?.label ?? "computer"}${item.expectedResponder ? ` · ${responderLabel(item.expectedResponder)}` : ""}`}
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
                    onChoice={(choice) => void replyToFollowUp(item, choice)}
                    onReply={() => setFollowUpReply(item)}
                    onPostToComment={(threadId) => void postToComment(item, threadId)}
                    busy={
                      followUps?.change.isPending === true ||
                      followUps?.postComment.isPending === true
                    }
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
      {!isComments && followUpReply && followUps && (
        <SheetFooter>
          <View className="gap-2 border-t border-line-hair bg-surface-card p-4">
            <View className="flex-row items-end gap-2">
              <TextInput
                accessibilityLabel="Reply to follow-up"
                autoFocus
                value={draft}
                onChangeText={setDraft}
                placeholder="Reply..."
                placeholderTextColor={colors.fgMuted}
                className="flex-1 rounded-card bg-fill-regular p-2 text-body text-fg"
                maxLength={4000}
                editable={!followUps.change.isPending}
                multiline
              />
              <Button
                accessibilityLabel="Send reply"
                disabled={!draft.trim()}
                loading={followUps.change.isPending}
                onPress={() => void replyToFollowUp(followUpReply, draft.trim())}
              >
                Send
              </Button>
            </View>
          </View>
        </SheetFooter>
      )}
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

function mobileCommentAuthorLabel(
  authorName: string,
  answeredBy?: ExplainerCommentAnswerAttribution,
  isOwn?: boolean,
): string {
  if (!answeredBy) return authorName;
  const agent =
    answeredBy === "claude-code" ? "Claude" : answeredBy === "codex" ? "Codex" : "Agent";
  return `${isOwn ? "You" : authorName}, with ${agent}\u2019s answer`;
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
      {thread.addressedInVersion !== null && (
        <Text className="text-caption font-semibold text-fg">
          {`Addressed in v${thread.addressedInVersion}`}
        </Text>
      )}
      {thread.messages.map((message) => (
        <View key={message.id} className="gap-1">
          <Text className="text-caption font-semibold text-fg-muted">
            {mobileCommentAuthorLabel(message.authorName, message.answeredBy, message.isOwn)}
          </Text>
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
