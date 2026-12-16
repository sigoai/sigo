import {
  buildCommentFollowUpPrompt,
  type ExplainerCommentThread,
  type ExplainerVersion,
  type FollowUp,
  type FollowUpCommentQuote,
  type FollowUpResponder,
  type SelectionAnchor,
} from "@sigo/explainers/contract";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { Text, TextInput, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, SheetHeader, SheetScrollView, useSheetBodyAlive } from "../ui/index.ts";
import type { FollowUpComputer } from "./explainer-follow-up-device.ts";
import {
  useMobileFollowUpResponderProbe,
  type useMobileFollowUpComputers,
  type useMobileFollowUps,
} from "./explainer-follow-ups.ts";
import type { MobileExplainerAccess } from "./explainer-request.ts";

export interface MobileMergeableComment {
  thread: ExplainerCommentThread;
  workspaceId: string;
  entryId: string;
}

export type AskSubject =
  | {
      body: ExplainerVersion;
      anchor: SelectionAnchor;
      commentQuotes?: FollowUpCommentQuote[] | undefined;
      initialQuestion?: string | undefined;
      availableComments?: MobileMergeableComment[] | undefined;
    }
  | { followUp: FollowUp; displayed?: ExplainerVersion | undefined };

export function mobileCommentThreadToQuote(
  thread: ExplainerCommentThread,
  workspaceId: string,
  entryId: string,
): FollowUpCommentQuote {
  const authorName = thread.messages[0]?.authorName.trim() || "Workspace member";
  return {
    workspaceId,
    entryId,
    threadId: thread.id,
    authorName,
    anchorQuote: thread.anchor.quote,
    messages: thread.messages.map((message) => ({
      authorName: message.authorName.trim() || "Workspace member",
      text: message.text.trim(),
    })),
  };
}

export function ExplainerAsk({
  access,
  subject,
  directory,
  change,
  onSaved,
}: {
  access: MobileExplainerAccess;
  subject: AskSubject;
  directory: ReturnType<typeof useMobileFollowUpComputers>;
  change: ReturnType<typeof useMobileFollowUps>["change"];
  onSaved: () => void;
}) {
  return (
    <ExplainerFollowUpComposer
      access={access}
      subject={subject}
      directory={directory}
      change={change}
      onSaved={onSaved}
    />
  );
}

function agentLabel(agent: "claude-code" | "codex" | undefined): string {
  if (agent === "claude-code") return "Claude";
  if (agent === "codex") return "Codex";
  return "Agent";
}

function ExplainerFollowUpComposer({
  access,
  subject,
  directory,
  change,
  onSaved,
}: {
  access: MobileExplainerAccess;
  subject: AskSubject;
  directory: ReturnType<typeof useMobileFollowUpComputers>;
  change: ReturnType<typeof useMobileFollowUps>["change"];
  onSaved: () => void;
}) {
  const alive = useSheetBodyAlive();
  const retarget = "followUp" in subject;
  const anchor = retarget ? subject.followUp.anchor : subject.anchor;
  const origin = retarget ? subject.displayed?.origin : subject.body.origin;
  const [commentQuotes, setCommentQuotes] = useState<FollowUpCommentQuote[]>(
    retarget ? [] : (subject.commentQuotes ?? []),
  );
  const [draft, setDraft] = useState(
    retarget ? subject.followUp.question : (subject.initialQuestion ?? ""),
  );
  const [edited, setEdited] = useState(false);
  const [followUpId] = useState(randomUUID);
  const [computerId, setComputerId] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string>();
  const colors = useThemeColors();
  const available = directory.isSuccess ? directory.data : [];
  const originComputer = origin?.environmentId
    ? available.find(({ id }) => id === origin.environmentId)
    : undefined;
  const computer =
    available.find(({ id }) => id === computerId) ??
    (computerId
      ? undefined
      : (originComputer ?? available.find(({ online }) => online) ?? available[0]));
  const probe = useMobileFollowUpResponderProbe(access, computer, origin, Boolean(computer));
  const isOriginTarget = Boolean(
    computer && origin?.environmentId === computer.id && origin.terminal && origin.conversation,
  );
  const expectedResponder: FollowUpResponder | undefined = !computer
    ? undefined
    : isOriginTarget
      ? (probe.data?.responder ??
        (computer.online && probe.isFetched ? "new-agent" : "original-conversation"))
      : "new-agent";
  const agent = agentLabel(origin?.conversation?.agent);
  const targetLabel = !computer
    ? "Choose computer"
    : isOriginTarget
      ? !computer.online
        ? `${agent} on ${computer.label}`
        : expectedResponder === "original-conversation"
          ? `${agent}, original conversation`
          : `New agent on ${computer.label}`
      : `New agent on ${computer.label}`;

  function choose(item: FollowUpComputer) {
    setComputerId(item.id);
    setChoosing(false);
    setError(undefined);
  }

  function toggleComment(item: MobileMergeableComment) {
    const exists = commentQuotes.some((quote) => quote.threadId === item.thread.id);
    if (exists && commentQuotes.length <= 1) return;
    const next = exists
      ? commentQuotes.filter((quote) => quote.threadId !== item.thread.id)
      : [...commentQuotes, mobileCommentThreadToQuote(item.thread, item.workspaceId, item.entryId)];
    setCommentQuotes(next);
    if (!edited) setDraft(buildCommentFollowUpPrompt(next));
  }

  async function send() {
    if (!computer || !draft.trim()) return;
    setError(undefined);
    try {
      await change.mutateAsync(
        retarget
          ? {
              kind: "retarget",
              followUp: subject.followUp,
              computer,
              ...(subject.displayed && { displayed: subject.displayed }),
              ...(expectedResponder && { expectedResponder }),
            }
          : {
              kind: "ask",
              body: subject.body,
              anchor,
              question: draft,
              computer,
              followUpId,
              ...(commentQuotes.length > 0 && { commentQuotes }),
              ...(expectedResponder && { expectedResponder }),
            },
      );
      if (alive.current) onSaved();
    } catch (problem) {
      if (alive.current)
        setError(problem instanceof Error ? problem.message : "Could not save the follow-up.");
    }
  }

  const mergeableComments =
    !retarget && commentQuotes.length > 0 && subject.availableComments
      ? subject.availableComments.filter(({ thread }) => thread.resolvedAt === null)
      : [];

  return (
    <>
      <SheetHeader
        title={
          retarget ? "Choose computer" : commentQuotes.length > 0 ? "Ask about comment" : "Ask"
        }
      />
      <SheetScrollView
        contentContainerClassName="gap-3 px-4 pb-4"
        keyboardShouldPersistTaps="handled"
      >
        <Text className="text-body text-fg-muted">{`\u201c${anchor.quote}\u201d`}</Text>
        {commentQuotes.length > 0 && (
          <View className="gap-2 rounded-card bg-fill-faint p-3">
            <Text className="text-caption font-semibold text-fg">
              {commentQuotes.length === 1
                ? "Quoted comment as reference"
                : `Quoted ${commentQuotes.length} comments as reference`}
            </Text>
            {commentQuotes.map((quote) => (
              <Text key={quote.threadId} className="text-caption text-fg-muted">
                {`${quote.authorName}: ${quote.messages.map((message) => message.text).join(" / ")}`}
              </Text>
            ))}
            {mergeableComments.length > 1 && (
              <View className="flex-row flex-wrap gap-2 pt-1">
                {mergeableComments.map((item) => {
                  const included = commentQuotes.some((quote) => quote.threadId === item.thread.id);
                  const author = item.thread.messages[0]?.authorName ?? "Workspace member";
                  return (
                    <Button
                      key={item.thread.id}
                      variant={included ? "secondary" : "ghost"}
                      disabled={included && commentQuotes.length <= 1}
                      onPress={() => toggleComment(item)}
                    >
                      {included ? `Included: ${author}` : `Include ${author}`}
                    </Button>
                  );
                })}
              </View>
            )}
          </View>
        )}
        <View className="gap-2 rounded-card bg-surface-card p-3">
          {retarget ? (
            <Text className="text-body text-fg">{draft}</Text>
          ) : (
            <TextInput
              accessibilityLabel="Your question"
              value={draft}
              onChangeText={(text) => {
                setDraft(text);
                setEdited(true);
              }}
              placeholder="Your question"
              placeholderTextColor={colors.fgMuted}
              className="min-h-24 text-body text-fg"
              multiline
              maxLength={4000}
              editable={!change.isPending}
            />
          )}
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Button
              variant="ghost"
              rightIcon="chevron-down"
              onPress={() => setChoosing(!choosing)}
              disabled={change.isPending || !available.length}
            >
              {targetLabel}
            </Button>
            <Button
              accessibilityLabel={
                retarget && subject.followUp.status !== "failed" ? "Move follow-up" : "Send"
              }
              disabled={
                !computer ||
                !draft.trim() ||
                (retarget &&
                  subject.followUp.status !== "failed" &&
                  computer.id === subject.followUp.environmentId)
              }
              loading={change.isPending}
              onPress={() => void send()}
            >
              {retarget && subject.followUp.status !== "failed" ? "Move follow-up" : "Send"}
            </Button>
          </View>
          {choosing &&
            available.map((item) => (
              <Button key={item.id} variant="secondary" onPress={() => choose(item)}>
                {item.online ? item.label : `${item.label} (offline)`}
              </Button>
            ))}
        </View>
        {directory.isError && (
          <Button variant="ghost" onPress={() => void directory.refetch()}>
            Try loading computers again
          </Button>
        )}
        {directory.isSuccess && !available.length && (
          <Text className="text-body text-fg-muted">Link a computer to send a follow-up.</Text>
        )}
        {computer && !computer.online && (
          <Text className="text-body text-fg-muted">{`${computer.label} is offline. It gets your question when it is back, or you can pick another computer.`}</Text>
        )}
        {computer && computer.online && isOriginTarget && expectedResponder === "new-agent" && (
          <Text className="text-body text-fg-muted">{`The original conversation is gone. A new ${agent} starts with this page, its source note, and your question.`}</Text>
        )}
        {computer &&
          computer.online &&
          isOriginTarget &&
          expectedResponder === "original-conversation" &&
          probe.data?.busy && (
            <Text className="text-body text-fg-muted">{`${agent} is finishing its current turn. Your question goes in right after.`}</Text>
          )}
        {error && (
          <Text accessibilityRole="alert" className="text-body text-danger">
            {error}
          </Text>
        )}
        <Text className="text-caption text-fg-muted">
          Only you see the question and the answer.
        </Text>
      </SheetScrollView>
    </>
  );
}
