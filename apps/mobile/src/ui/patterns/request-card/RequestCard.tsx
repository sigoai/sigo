// What an agent asks (RequestCard board, phone): the question, what it is about word for word, and the options. It is
// the upper part of Chat's bottom card; own words go in the message field below it (decisions 0198, 0199).
import type { ChatAnswered, ChatFileChange, ChatRequest } from "@sigo/daemon-protocol";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { ChatLines } from "../chat-thread/ChatLines.tsx";
import { ChatMarkdown } from "../chat-thread/ChatMarkdown.tsx";
import { useChatLook } from "../chat-thread/useChatLook.ts";
import { RequestOptions } from "./RequestOptions.tsx";
import type { ChatAnswering } from "./useChatAnswer.ts";

export interface RequestCardProps {
  readonly request: ChatRequest;
  readonly answering: ChatAnswering;
  /** A keyboard is attached and its number keys choose. */
  readonly numbers?: boolean | undefined;
  /** Many options scroll by themselves; false where the page around the card does. */
  readonly scrolls?: boolean | undefined;
}

export function RequestCard({ request, answering, numbers, scrolls }: RequestCardProps) {
  const colors = useThemeColors();
  const { strong } = useChatLook();
  const { question, step, count, back, problem } = answering;
  if (!question) return null;
  const { about, command, files } = request;
  const steps = `Question ${step + 1} of ${count}`;
  return (
    <View testID="request-card" accessibilityLabel="Waiting for reply" className="pb-[4px]">
      <View className="px-[18px] pt-[18px]">
        {step > 0 ? (
          <Pressable
            testID="request-card-back"
            accessibilityRole="button"
            accessibilityLabel={`${steps}. Back to question ${step}`}
            onPress={back}
            className="-mt-[12px] min-h-[44px] flex-row items-center gap-[6px] self-start active:opacity-70"
          >
            <Icon name="chevron-back" size={12} color={colors.fgMuted} />
            <Text className="text-body text-fg-muted">{steps}</Text>
          </Pressable>
        ) : (
          count > 1 && <Text className="mb-[6px] text-body text-fg-muted">{steps}</Text>
        )}
        <Text accessibilityRole="header" className={`text-title-lg text-fg ${strong}`}>
          {question.text}
        </Text>
        {question.several && (
          <Text className="mt-[6px] text-callout text-fg-muted">You can choose more than one.</Text>
        )}
        {step === 0 && about !== "" && (
          <View className="mt-[6px]">
            <ChatMarkdown text={about} />
          </View>
        )}
        {step === 0 && command !== "" && (
          <ScrollView
            accessibilityLabel="Will run"
            nestedScrollEnabled
            className="mt-[12px] max-h-[160px] grow-0 rounded-[16px] bg-fill-faint"
            contentContainerClassName="px-[14px] py-[12px]"
            alwaysBounceVertical={false}
          >
            <Text selectable className="font-mono text-[14px] leading-[21px] text-fg">
              {command}
            </Text>
          </ScrollView>
        )}
        {step === 0 && files.map((file) => <RequestedChange key={file.file} change={file} />)}
        {problem !== "" && (
          <Text
            accessibilityLiveRegion="polite"
            testID="request-card-problem"
            className="mt-[10px] text-body text-danger"
          >
            {problem}
          </Text>
        )}
      </View>
      <View className="mt-[14px]">
        <RequestOptions answering={answering} numbers={numbers} scrolls={scrolls} />
      </View>
    </View>
  );
}

/** A file the agent wants to change; it opens to the change, which is what is being decided. */
function RequestedChange({ change }: { readonly change: ChatFileChange }) {
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const { path, added, removed, lines } = change;
  return (
    <View className="mt-[6px]">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${path}, ${added} lines added, ${removed} removed`}
        accessibilityState={{ expanded: open }}
        disabled={lines.length === 0}
        onPress={() => setOpen((before) => !before)}
        className="min-h-[44px] flex-row items-center gap-[8px] active:opacity-70"
      >
        <Text className="min-w-0 shrink font-mono text-[14px] leading-[20px] text-fg">{path}</Text>
        <Text className="text-body tabular-nums">
          <Text className="text-fg-diff-added">{`+${added}`}</Text>{" "}
          <Text className="text-fg-diff-removed">{`\u2212${removed}`}</Text>
        </Text>
        {lines.length > 0 && (
          <Icon
            accessible={false}
            name={open ? "chevron-down" : "chevron-forward"}
            size={12}
            color={colors.fgMuted}
          />
        )}
      </Pressable>
      {open && (
        <ScrollView nestedScrollEnabled className="max-h-[240px] grow-0 rounded-[16px]">
          <ChatLines lines={lines} />
        </ScrollView>
      )}
    </View>
  );
}

/** Somebody else answered: the card stays for a moment, neutral, and says where and what (rule A13). */
export function AnsweredRequest({ answered }: { readonly answered: ChatAnswered }) {
  const { question, answer, device } = answered;
  return (
    <View
      testID="request-card-answered"
      accessibilityLabel="Answered"
      className="gap-[4px] p-[18px]"
    >
      <Text className="text-title text-fg-muted">{question}</Text>
      <Text className="text-body text-fg-muted">
        {device === "" ? "Answered" : `Answered on ${device}`}
      </Text>
      {answer !== "" && <Text className="text-callout text-fg">{answer}</Text>}
    </View>
  );
}
