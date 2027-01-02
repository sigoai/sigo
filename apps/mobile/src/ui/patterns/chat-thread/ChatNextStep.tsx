// What an answer or a finished turn leads to (IOSChat `next`, `home`, `result`): the next thing that waits or the way
// back to Terminals, above the message field (rule A11), and the result of a turn in place of it (rule T20).
import type { ChatFileChange } from "@sigo/daemon-protocol";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Press } from "../../primitives/press/Press.tsx";
import { NEW_CARD_MS } from "../request-card/useChatAnswer.ts";
import { ChatCapsule } from "./ChatNote.tsx";
import { ChangedFiles } from "./ChatRows.tsx";
import { useAfter } from "./useAfter.ts";
import { useChatLook } from "./useChatLook.ts";

/** What else waits for the person. */
export interface ChatNext {
  readonly name: string;
  readonly question: string;
  /** How many wait, this one with them. */
  readonly left: number;
  /** 30 px: who asks. */
  readonly mark?: ReactNode;
  readonly onOpen: () => void;
}

/** A row that leads to what waits next, or a button back to Terminals when nothing does. */
export function AfterAnswer({
  next,
  onHome,
}: {
  readonly next: ChatNext | undefined;
  readonly onHome: (() => void) | undefined;
}) {
  const colors = useThemeColors();
  const { radius, strong } = useChatLook();
  const ios = useMobilePlatform() === "ios";
  // It takes the place of the question, so a tap meant for an option must not open it (rule A6).
  const settled = useAfter(NEW_CARD_MS, next?.name ?? "home");
  if (!next)
    return onHome ? (
      <ChatCapsule label="Back to Terminals" tone="primary" onPress={() => settled && onHome()} />
    ) : null;
  const count = `Next, ${next.left} left`;
  return (
    // The row is a little see-through, so it brings the ground it stands on, over a terminal too.
    <View className={`bg-surface-canvas ${radius}`}>
      <Press
        testID="chat-next"
        accessibilityRole="button"
        accessibilityLabel={`${count}. ${next.name}: ${next.question}`}
        onPress={() => settled && next.onOpen()}
        className={`min-h-[66px] flex-row items-center gap-[14px] bg-fill-key px-[16px] py-[10px] active:bg-fill-key-active ${radius} ${ios ? "border-[0.5px] border-line-glass" : ""}`}
      >
        {next.mark}
        <View className="min-w-0 flex-1">
          <Text className="text-label text-fg-muted">{count}</Text>
          <Text numberOfLines={1} className={`text-title text-fg ${strong}`}>
            {next.question || next.name}
          </Text>
        </View>
        <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgSubtle} />
      </Press>
    </View>
  );
}

/**
 * What a turn has done, and the two ways to go on.
 * shortcut: the files stand for the sentence and the picture of the board; draw those when the Host daemon sends them.
 */
export function TurnResult({
  files,
  onOpenChanges,
  onChange,
  onGood,
}: {
  readonly files: readonly ChatFileChange[];
  readonly onOpenChanges: ((file?: string) => void) | undefined;
  /** The message field comes back, to say what should be different. */
  readonly onChange: () => void;
  readonly onGood: () => void;
}) {
  return (
    <View testID="chat-result" accessibilityLabel="Result" className="px-[18px] pb-[18px] pt-[8px]">
      <ChangedFiles lead files={files} onOpenChanges={onOpenChanges} />
      <View className="mt-[8px] flex-row flex-wrap gap-[8px]">
        <ChatCapsule half label="Change something…" tone="strong" onPress={onChange} />
        <ChatCapsule half label="Looks good" tone="primary" onPress={onGood} />
      </View>
    </View>
  );
}
