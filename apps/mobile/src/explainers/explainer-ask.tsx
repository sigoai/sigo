import type { ExplainerVersion, FollowUp, SelectionAnchor } from "@sigo/explainers/contract";
import { setStringAsync } from "expo-clipboard";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { Text, TextInput, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, SheetHeader, SheetScrollView, useSheetBodyAlive } from "../ui/index.ts";
import type { FollowUpComputer } from "./explainer-follow-up-device.ts";
import type { useMobileFollowUpComputers, useMobileFollowUps } from "./explainer-follow-ups.ts";

export type AskSubject =
  | { body: ExplainerVersion; anchor: SelectionAnchor }
  | { commentDraft: string; anchor: SelectionAnchor }
  | { followUp: FollowUp; displayed?: ExplainerVersion | undefined };

export function ExplainerAsk({
  subject,
  directory,
  change,
  onSaved,
}: {
  subject: AskSubject;
  directory: ReturnType<typeof useMobileFollowUpComputers>;
  change: ReturnType<typeof useMobileFollowUps>["change"];
  onSaved: () => void;
}) {
  if ("commentDraft" in subject) return <ExplainerCommentDraft subject={subject} />;
  return (
    <ExplainerFollowUpComposer
      subject={subject}
      directory={directory}
      change={change}
      onSaved={onSaved}
    />
  );
}

function ExplainerCommentDraft({
  subject,
}: {
  subject: Extract<AskSubject, { commentDraft: string }>;
}) {
  const [draft, setDraft] = useState(subject.commentDraft);
  const [status, setStatus] = useState<string>();
  const colors = useThemeColors();
  return (
    <>
      <SheetHeader title="Ask about this comment" />
      <SheetScrollView contentContainerClassName="gap-3 px-4 pb-4">
        <Text className="text-body text-fg-muted">{subject.anchor.quote}</Text>
        <TextInput
          accessibilityLabel="Draft for your agent"
          value={draft}
          onChangeText={setDraft}
          placeholder="Your question"
          placeholderTextColor={colors.fgMuted}
          className="min-h-24 text-body text-fg"
          multiline
          maxLength={4000}
        />
        <Button
          variant="secondary"
          disabled={!draft.trim()}
          onPress={() => {
            void setStringAsync(draft)
              .catch(() => false)
              .then((copied) =>
                setStatus(copied ? "Prompt copied." : "Could not copy the prompt."),
              );
          }}
        >
          Copy prompt
        </Button>
        {status && (
          <Text accessibilityLiveRegion="polite" className="text-caption text-fg-muted">
            {status}
          </Text>
        )}
      </SheetScrollView>
    </>
  );
}

function ExplainerFollowUpComposer({
  subject,
  directory,
  change,
  onSaved,
}: {
  subject: Exclude<AskSubject, { commentDraft: string }>;
  directory: ReturnType<typeof useMobileFollowUpComputers>;
  change: ReturnType<typeof useMobileFollowUps>["change"];
  onSaved: () => void;
}) {
  const alive = useSheetBodyAlive();
  const retarget = "followUp" in subject;
  const anchor = retarget ? subject.followUp.anchor : subject.anchor;
  const [draft, setDraft] = useState(retarget ? subject.followUp.question : "");
  const [followUpId] = useState(randomUUID);
  const [computerId, setComputerId] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string>();
  const colors = useThemeColors();
  const available = directory.isSuccess ? directory.data : [];
  const computer =
    available.find(({ id }) => id === computerId) ??
    (computerId ? undefined : (available.find(({ online }) => online) ?? available[0]));

  function choose(item: FollowUpComputer) {
    setComputerId(item.id);
    setChoosing(false);
    setError(undefined);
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
            }
          : { kind: "ask", body: subject.body, anchor, question: draft, computer, followUpId },
      );
      if (alive.current) onSaved();
    } catch (problem) {
      if (alive.current)
        setError(problem instanceof Error ? problem.message : "Could not save the follow-up.");
    }
  }

  return (
    <>
      <SheetHeader title={retarget ? "Choose computer" : "Ask"} />
      <SheetScrollView
        contentContainerClassName="gap-3 px-4 pb-4"
        keyboardShouldPersistTaps="handled"
      >
        <Text className="text-body text-fg-muted">{`\u201c${anchor.quote}\u201d`}</Text>
        <View className="gap-2 rounded-card bg-surface-card p-3">
          {retarget ? (
            <Text className="text-body text-fg">{draft}</Text>
          ) : (
            <TextInput
              accessibilityLabel="Your question"
              value={draft}
              onChangeText={setDraft}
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
              {computer?.label ?? "Choose computer"}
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
