// iOS RequestCard (RequestCard board platform=ios, decisions 0031, 0034): pinned above the chat composer when a terminal is blocked;
// amber background and thin border only indicate it needs attention. Keys and options all have 44pt hit targets; no mode infers or highlights an option.
import type { ChatTool } from "@sigo/conversations/headless";
import { Pressable, Text, View } from "react-native";

import { ChatToolRow } from "../chat-thread/ChatToolRow.tsx";
import { waitedLabel } from "./waitedLabel.ts";

/** Request option provided by core: `key` is the key sent to the terminal (`1`, `2`, ...), and `text` is the option text. */
export interface RequestOption {
  readonly key: string;
  readonly text: string;
  /** Under the label, as the agent's question tool words it (decision 0119 §6). */
  readonly description?: string | undefined;
  /** `Other reply…`: opens the terminal, where the agent takes typed text, instead of sending `key`. */
  readonly opensTerminal?: boolean | undefined;
}

/** Key row in key mode: `key` is passed to `onKey`, `glyph` is the keycap label, and `label` is the accessibility label. */
const REQUEST_KEYS = [
  { key: "1", glyph: "1", label: "Send key 1" },
  { key: "2", glyph: "2", label: "Send key 2" },
  { key: "3", glyph: "3", label: "Send key 3" },
  { key: "enter", glyph: "⏎", label: "Send Enter" },
  { key: "escape", glyph: "esc", label: "Send Esc" },
] as const;

export interface RequestCardProps {
  /** Timestamp (ms) when waiting started; elapsed wait time is computed in the component from `now`. */
  readonly waitedSince: number | null;
  /** Current timestamp provided by the caller's clock so the component stays pure. */
  readonly now: number;
  /** Question text (`status.msg`), or the question as the agent's question tool asks it. */
  readonly question: string;
  /** The question tool's short header, before `Waiting for reply` (decision 0119 §6). */
  readonly header?: string | undefined;
  /** The options are only in the terminal (several questions at once, or a multiple choice): only the way there. */
  readonly inTerminal?: boolean | undefined;
  /** Number of other terminals still waiting for you; hides the "N more" link when 0. */
  readonly others: number;
  /** Options from core; renders option mode (full-width rows) when provided, or key mode (`1`-`3`, Enter, `esc`) otherwise. */
  readonly options?: readonly RequestOption[] | undefined;
  /** The tool a permission request asks about, drawn as its Chat row opened to the change (decision 0106). */
  readonly tool?: ChatTool | undefined;
  /** Called when a key or option is pressed with the key name to send to the terminal (`1`, `enter`, `escape`, or the option `key`). */
  readonly onKey: (key: string) => void;
  /** "Handle in terminal": switch to the terminal view. */
  readonly onTerminal: () => void;
  /** "N more": jump back to Inbox. */
  readonly onInbox: () => void;
}

export function RequestCard({
  waitedSince,
  now,
  question,
  header,
  inTerminal,
  others,
  options,
  tool,
  onKey,
  onTerminal,
  onInbox,
}: RequestCardProps) {
  const waited = waitedLabel(waitedSince, now);
  return (
    <View
      testID="request-card"
      accessibilityLabel="Waiting for reply"
      className="gap-[8px] rounded-grouped border-[0.5px] border-status-attention-ring bg-status-attention-dim px-[14px] pb-[14px] pt-[12px]"
    >
      <View className="flex-row items-center gap-[6px]">
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="h-[13px] w-[13px] items-center justify-center rounded-full border-[1.8px] border-status-attention"
        >
          <View className="h-[5px] w-[5px] rounded-full bg-status-attention" />
        </View>
        <Text className="flex-1 text-label font-semibold text-status-attention">
          {[header, "Waiting for reply", waited].filter(Boolean).join(" · ")}
        </Text>
        {others > 0 && (
          <Pressable
            testID="request-card-inbox"
            accessibilityRole="link"
            onPress={onInbox}
            hitSlop={12}
          >
            <Text className="text-label text-fg-muted">{others} more</Text>
          </Pressable>
        )}
      </View>
      <Text className="text-title font-semibold text-fg">{question}</Text>
      {tool && <ChatToolRow tool={tool} />}
      {inTerminal ? (
        <>
          <Text className="text-body text-fg-muted">
            The options are in the terminal; check them there, then come back
          </Text>
          <Pressable
            testID="request-card-terminal"
            accessibilityRole="link"
            onPress={onTerminal}
            className="h-[44px] justify-center self-start px-[2px]"
          >
            <Text className="text-body font-medium text-accent">Handle in terminal</Text>
          </Pressable>
        </>
      ) : options ? (
        <View className="gap-[6px]">
          {options.map((option) => (
            <Pressable
              key={option.key}
              testID={`request-card-option-${option.key}`}
              accessibilityRole="button"
              accessibilityLabel={`${option.key} ${option.text}`}
              onPress={() => (option.opensTerminal ? onTerminal() : onKey(option.key))}
              className={`flex-row gap-[12px] rounded-xl bg-fill-key px-[14px] active:bg-fill-key-active ${
                option.description ? "min-h-[44px] items-start py-[10px]" : "h-[44px] items-center"
              }`}
            >
              <Text className="font-mono text-label text-fg-subtle">{option.key}</Text>
              <View className="min-w-0 flex-1 gap-[2px]">
                <Text numberOfLines={1} className="text-title text-fg">
                  {option.text}
                </Text>
                {option.description && (
                  <Text className="text-label text-fg-subtle">{option.description}</Text>
                )}
              </View>
            </Pressable>
          ))}
        </View>
      ) : (
        <View className="flex-row flex-wrap items-center gap-[6px]">
          {REQUEST_KEYS.map((item) => (
            <Pressable
              key={item.key}
              testID={`request-card-key-${item.key}`}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              onPress={() => onKey(item.key)}
              className="h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-fill-key px-[10px] active:bg-fill-key-active"
            >
              <Text className="text-body text-fg font-mono-medium">{item.glyph}</Text>
            </Pressable>
          ))}
          <View className="flex-1" />
          <Pressable
            testID="request-card-terminal"
            accessibilityRole="link"
            onPress={onTerminal}
            className="h-[44px] justify-center px-[2px]"
          >
            <Text className="text-body font-medium text-accent">Handle in terminal</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}
