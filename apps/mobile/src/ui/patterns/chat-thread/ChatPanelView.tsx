// What Sigo does not read as a question: the agent's own screen, live, with a button for each key it takes (ChatPanel
// board, rule A4). Its lines keep their columns: they never wrap or shrink, and move sideways together. What is typed
// in the message field goes into it.
import type { ChatTerminal } from "@sigo/conversations/client";
import type { ChatPanel, ChatPanelKey, ChatScreen, ChatSpan } from "@sigo/daemon-protocol";
import type { TerminalPalette } from "@sigo/design-tokens";
import { Fragment, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View, type ScrollViewInstance } from "react-native";

import { openLink } from "../../../platform/open-link.ts";
import { useTerminalPalette } from "../../../platform/theme/useTerminalPalette.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { NEW_CARD_MS } from "../request-card/useChatAnswer.ts";
import { cssColor, screenLines } from "./chatScreen.ts";
import { useAfter } from "./useAfter.ts";
import { useChatLook } from "./useChatLook.ts";

const ARROWS: Readonly<Record<string, { readonly label: string; readonly icon: IconName }>> = {
  up: { label: "Up", icon: "arrow-up" },
  down: { label: "Down", icon: "arrow-down" },
  left: { label: "Left", icon: "arrow-back" },
  right: { label: "Right", icon: "arrow-forward" },
};

export function ChatPanelView({
  panel,
  agentName,
  press,
  title = panel.title,
  text = panel.text,
  whole = false,
}: {
  readonly panel: ChatPanel;
  readonly agentName: string;
  readonly press: ChatTerminal["press"] | undefined;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  /** It takes the place of the messages. */
  readonly whole?: boolean | undefined;
}) {
  const { strong } = useChatLook();
  const [problem, setProblem] = useState("");
  const settled = useAfter(NEW_CARD_MS, panel.id);
  const { id, screen, keys, link } = panel;
  const words = keys.filter(({ label }) => label !== "");
  const arrows = keys.filter(({ label }) => label === "");

  function onKey({ key }: ChatPanelKey) {
    if (!settled || !press) return;
    setProblem("");
    void press(id, { key }).then((refusal) => refusal && setProblem(refusal.text));
  }

  return (
    <View
      testID="chat-panel"
      accessibilityLabel={`${agentName} shows this`}
      className={whole ? "flex-1" : ""}
    >
      {title !== "" && (
        <View className="gap-[2px] px-[18px] pt-[18px]">
          <Text className={`text-title text-fg ${strong}`}>{title}</Text>
          {text !== "" && <Text className="text-body text-fg-muted">{text}</Text>}
        </View>
      )}
      {screen && <Screen screen={screen} label={`The screen of ${agentName}`} whole={whole} />}
      {problem !== "" && (
        <Text
          accessibilityLiveRegion="polite"
          className="px-[18px] pb-[12px] text-body text-danger"
        >
          {problem}
        </Text>
      )}
      {(words.length > 0 || arrows.length > 0 || link !== "") && (
        <View
          accessibilityRole="toolbar"
          accessibilityLabel="Keys"
          className="flex-row flex-wrap gap-[6px] px-[12px] pb-[14px]"
        >
          {link !== "" && (
            <Key label="Open sign-in page" primary onPress={() => void openLink(link)} />
          )}
          {words.map((key) => (
            <Key
              key={key.key}
              label={key.label}
              testID={`chat-panel-key-${key.key}`}
              onPress={() => onKey(key)}
            />
          ))}
          {arrows.length > 0 && <Arrows arrows={arrows} onKey={onKey} />}
        </View>
      )}
    </View>
  );
}

function Key({
  label,
  primary = false,
  testID,
  onPress,
}: {
  readonly label: string;
  readonly primary?: boolean;
  readonly testID?: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      className={`min-h-[44px] justify-center rounded-full px-[14px] py-[8px] active:opacity-70 ${primary ? "bg-fill-primary" : "bg-fill-regular"}`}
    >
      <Text className={`text-body font-medium ${primary ? "text-fg-on-primary" : "text-fg"}`}>
        {label}
      </Text>
    </Pressable>
  );
}

/** The arrow keys are one control, as wide as the panel, in the order the agent names them. */
function Arrows({
  arrows,
  onKey,
}: {
  readonly arrows: readonly ChatPanelKey[];
  readonly onKey: (key: ChatPanelKey) => void;
}) {
  const colors = useThemeColors();
  return (
    <View
      accessibilityLabel="Arrow keys"
      className="w-full flex-row overflow-hidden rounded-full bg-fill-regular"
    >
      {arrows.map((key) => {
        const arrow = ARROWS[key.key];
        return arrow ? (
          <Pressable
            key={key.key}
            testID={`chat-panel-key-${key.key}`}
            accessibilityRole="button"
            accessibilityLabel={arrow.label}
            onPress={() => onKey(key)}
            className="h-[44px] flex-1 items-center justify-center active:bg-fill-key-active"
          >
            <Icon name={arrow.icon} size={18} color={colors.fg} />
          </Pressable>
        ) : null;
      })}
    </View>
  );
}

function Screen({
  screen,
  label,
  whole,
}: {
  readonly screen: ChatScreen;
  readonly label: string;
  readonly whole: boolean;
}) {
  const terminal = useTerminalPalette();
  const scroll = useRef<ScrollViewInstance>(null);
  const lines = screenLines(screen);
  return (
    <ScrollView
      ref={scroll}
      testID="chat-panel-screen"
      accessibilityLabel={label}
      className={whole ? "flex-1" : "max-h-[266px] grow-0"}
      contentContainerClassName={whole ? "grow justify-end" : ""}
      keyboardShouldPersistTaps="always"
      alwaysBounceVertical={false}
      // The end of the screen is where the agent is.
      onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        className="grow-0"
        contentContainerClassName="px-[18px] pb-[14px] pt-[18px]"
      >
        <Text className="font-mono text-label leading-[19px] text-fg-terminal">
          {lines.map((spans, line) => (
            // oxlint-disable-next-line react/no-array-index-key -- a screen is drawn by position
            <Fragment key={line}>
              {line > 0 && "\n"}
              {spans.map((span, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- a screen is drawn by position
                <Text key={index} className={spanClass(span)} style={spanStyle(span, terminal)}>
                  {span.text}
                </Text>
              ))}
            </Fragment>
          ))}
        </Text>
      </ScrollView>
    </ScrollView>
  );
}

function spanClass({ bold, dim, color, underline }: ChatSpan): string {
  return [
    bold && "font-mono-bold",
    dim && color === undefined && "text-fg-terminal-dim",
    underline && "underline",
  ]
    .filter(Boolean)
    .join(" ");
}

function spanStyle({ color, background, inverse }: ChatSpan, terminal: TerminalPalette) {
  const front = color === undefined ? undefined : cssColor(color);
  const back = background === undefined ? undefined : cssColor(background);
  if (inverse)
    return {
      color: back ?? terminal.background,
      backgroundColor: front ?? terminal.foreground,
    };
  return { ...(front && { color: front }), ...(back && { backgroundColor: back }) };
}
