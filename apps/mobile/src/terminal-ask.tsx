// What the agent asks, over the keys of its terminal, and what comes after the answer (IOSTerminal `question`, `next`).
import type { TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";
import { View } from "react-native";

import { useWaitingChat } from "./inbox/waiting-answer.tsx";
import { AfterAnswer, READING_COLUMN, TerminalChoices, type ChatNext } from "./ui/index.ts";

export function TerminalAsk({
  service,
  reference,
  live,
  next,
  onHome,
}: {
  readonly service: URL;
  readonly reference: TerminalReference;
  readonly live: boolean;
  readonly next: ChatNext | undefined;
  readonly onHome: () => void;
}) {
  const [answered, setAnswered] = useState(false);
  const { request, answering } = useWaitingChat(service, reference, live, () => setAnswered(true));
  if (answered && request) setAnswered(false);
  // A question with several answers is ticked in the terminal itself, or in the chat.
  if (request && answering.question?.several === false)
    return (
      <View className="pt-[8px]">
        <TerminalChoices answering={answering} />
      </View>
    );
  if (!answered || request) return null;
  return (
    <View className={`${READING_COLUMN} px-[16px] pt-[8px]`}>
      <AfterAnswer next={next} onHome={onHome} />
    </View>
  );
}
