// What a Review, a failed Question, a request of an agent and a card of the Bot have in common on a phone (ReviewCard and
// BotDecisionCard boards, platform=ios and android).
import type { AskingBotView, SettledLine, TaskComputerView } from "@sigo/bots/contract";
import { Children, createContext, use, type ReactNode } from "react";
import { Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { AgentMark } from "../../primitives/agent-mark/AgentMark.tsx";
import { BotAvatar } from "../../primitives/bot-avatar/BotAvatar.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Press } from "../../primitives/press/Press.tsx";
import { ChatCapsule } from "../chat-thread/ChatNote.tsx";
import { useChatLook } from "../chat-thread/useChatLook.ts";
import { VerdictMark } from "./cardMarks.tsx";

/** Where the card is shown. A chat already says who asks and where (rule A1). */
export type DecisionCardPlace =
  /** In the text of the conversation. */
  | { readonly kind: "chat" }
  /**
   * In the one card at the bottom of the conversation, above the message field (decision 0225). It has no frame of its
   * own, and no button for words: they go in the field below.
   */
  | {
      readonly kind: "bottom";
      /** The agent that asks. */
      readonly agent?: string | undefined;
      /** Only used where nothing but the terminal can answer. */
      readonly onOpenTerminal?: (() => void) | undefined;
    }
  | {
      /** The deck of `Needs you` on Home. */
      readonly kind: "home";
      readonly bot: AskingBotView | undefined;
      readonly computer: TaskComputerView;
      readonly onOpenChat: () => void;
      /** Puts the card at the end of the deck. It is not an answer. */
      readonly onLater: () => void;
    };

/** The parts of a card at the bottom of the conversation stand closer together. */
const Bare = createContext(false);

export function CardSurface({
  label,
  place = "chat",
  testID,
  children,
}: {
  readonly label: string;
  readonly place?: DecisionCardPlace["kind"] | undefined;
  readonly testID: string;
  readonly children: ReactNode;
}) {
  const { radius } = useChatLook();
  const bare = place === "bottom";
  return (
    <Bare value={bare}>
      <View
        testID={testID}
        accessibilityLabel={label}
        className={
          bare
            ? "px-[18px] pb-[14px] pt-[18px]"
            : `${radius} bg-surface-card px-[18px] pb-[18px] pt-4`
        }
      >
        {children}
      </View>
    </Bare>
  );
}

/** The title, the items and the pictures of one result fit in this; a longer one scrolls. */
const READING_HEIGHT = 470;
/** The header of the page and the conversation keep the rest. */
const READING_SHARE = 0.56;

/** At the bottom of a conversation what is read scrolls, so the buttons below stay in reach (decision 0279). */
export function CardScroll({ children }: { readonly children: ReactNode }) {
  const { height } = useWindowDimensions();
  if (!use(Bare)) return children;
  return (
    <ScrollView
      testID="card-scroll"
      nestedScrollEnabled
      alwaysBounceVertical={false}
      keyboardShouldPersistTaps="always"
      className="-mx-[18px] -mt-[18px] grow-0"
      contentContainerClassName="px-[18px] pt-[18px]"
      style={{ maxHeight: Math.min(READING_HEIGHT, height * READING_SHARE) }}
    >
      {children}
    </ScrollView>
  );
}

/**
 * Who asks when that is not already on the screen, what it is, and since when. In a conversation only what is new there:
 * the Task or the service.
 */
export function CardHeader({
  place,
  mark,
  what,
  waiting,
}: {
  readonly place: DecisionCardPlace;
  /** On Home, a word in color before the rest. */
  readonly mark?: "failed" | "guardrail" | undefined;
  readonly what: string | undefined;
  readonly waiting: string;
}) {
  const { strong } = useChatLook();
  if (place.kind !== "home")
    return (
      what && (
        <View className="mb-1.5 flex-row items-center gap-2">
          {place.kind === "bottom" && place.agent !== undefined && (
            <AgentMark agent={place.agent} />
          )}
          <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
            {what}
          </Text>
        </View>
      )
    );
  return (
    <View className="mb-3 flex-row items-center gap-2.5">
      {place.bot && (
        <BotAvatar seed={place.bot.avatar.seed} tone={place.bot.avatar.tone} size="sm" />
      )}
      <View className="min-w-0 flex-1">
        <Text numberOfLines={1} className={`text-body text-fg ${strong}`}>
          {place.bot?.name}
        </Text>
        <Text numberOfLines={1} className="text-label text-fg-muted">
          {mark === "failed" && <Text className={`text-danger ${strong}`}>{"Failed \u00b7 "}</Text>}
          {mark === "guardrail" && (
            <Text className={`text-status-attention ${strong}`}>{"Guardrail \u00b7 "}</Text>
          )}
          {what}
        </Text>
      </View>
      <Text className="text-label tabular-nums text-fg-muted">{waiting}</Text>
    </View>
  );
}

export function CardTitle({ children }: { readonly children: string }) {
  const { strong } = useChatLook();
  return (
    <Text accessibilityRole="header" className={`text-title-lg text-fg ${strong}`}>
      {children}
    </Text>
  );
}

export function CardText({ children }: { readonly children: ReactNode }) {
  return (
    <Text className={`mt-1 text-fg-muted ${use(Bare) ? "text-body" : "text-callout"}`}>
      {children}
    </Text>
  );
}

/** What the person had sent. */
export function CardMessage({ children }: { readonly children: string }) {
  return (
    <View className="mt-3 self-start rounded-[18px] bg-fill-regular px-4 py-2.5">
      <Text accessibilityLabel={`Your message. ${children}`} className="text-callout text-fg">
        {children}
      </Text>
    </View>
  );
}

/** What a list above does not show. */
export function CardMissing({ lines }: { readonly lines: readonly string[] }) {
  return (
    <View className="mt-1">
      {lines.map((line) => (
        <Text key={line} className="text-body text-fg-muted">
          {line}
        </Text>
      ))}
    </View>
  );
}

/** Something about the whole card that stops the answer. It is announced. */
export function CardBlock({
  title,
  text,
  children,
}: {
  readonly title: string;
  readonly text: string;
  readonly children?: ReactNode;
}) {
  return (
    <View className="mt-3.5 gap-0.5 rounded-[16px] bg-fill-regular px-4 py-3.5">
      <View accessibilityLiveRegion="polite" className="gap-0.5">
        <Text className="text-callout font-semibold text-fg">{title}</Text>
        <Text className="text-body text-fg-muted">{text}</Text>
      </View>
      {children}
    </View>
  );
}

export function CardProblem({ children }: { readonly children: ReactNode }) {
  return (
    <Text accessibilityLiveRegion="polite" className="mt-3 text-body text-danger">
      {children}
    </Text>
  );
}

/** What the button does, before it is pressed. */
export function CardEffect({ children }: { readonly children: string }) {
  return <Text className="mt-3 text-label text-fg-muted">{children}</Text>;
}

/** Words that go with the answer. Return makes a new line; the button sends. */
export function CardNote({
  label,
  value,
  editable,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly editable: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <View className="mt-4 gap-1.5">
      <Text className="text-label font-medium text-fg-muted">{label}</Text>
      <TextInput
        accessibilityLabel={label}
        // A press opened it to be written in.
        autoFocus
        multiline
        editable={editable}
        value={value}
        onChangeText={onChange}
        textAlignVertical="top"
        className="max-h-60 min-h-[88px] rounded-[16px] bg-fill-faint px-[14px] py-3 text-callout text-fg"
      />
    </View>
  );
}

/**
 * The way on comes first. `row`: short answers stand beside each other. `words`: each is as wide as its words need, and
 * large text puts them under each other.
 */
export function CardActions({
  row = false,
  children,
}: {
  readonly row?: boolean | "words" | undefined;
  readonly children: ReactNode;
}) {
  if (!row) return <View className="mt-4 gap-2">{children}</View>;
  if (row === "words")
    return (
      <View className="mt-3 flex-row flex-wrap gap-2">
        {Children.map(children, (child) => child && <View className="grow">{child}</View>)}
      </View>
    );
  return (
    <View className="mt-4 flex-row gap-2">
      {Children.map(children, (child) => (
        <View className="flex-1">{child}</View>
      ))}
    </View>
  );
}

const TONES = {
  primary: "primary",
  secondary: "strong",
  ghost: "plain",
  destructive: "danger",
} as const;

export function CardButton({
  tone,
  disabled,
  testID,
  onPress,
  children,
}: {
  readonly tone: keyof typeof TONES;
  readonly disabled?: boolean;
  readonly testID?: string | undefined;
  readonly onPress: () => void;
  readonly children: string;
}) {
  return (
    <ChatCapsule
      label={children}
      tone={TONES[tone]}
      disabled={disabled}
      testID={testID}
      onPress={onPress}
    />
  );
}

/** A small button inside the card, next to what it is about. */
export function CardSmallButton({
  disabled = false,
  label,
  testID,
  onPress,
  className = "mt-2.5 self-start",
  children,
}: {
  readonly disabled?: boolean;
  /** What a screen reader says when the word alone is not enough. */
  readonly label?: string | undefined;
  readonly testID?: string | undefined;
  readonly onPress: () => void;
  /** Its place only. */
  readonly className?: string | undefined;
  readonly children: string;
}) {
  const { strong } = useChatLook();
  return (
    <Press
      accessibilityRole="button"
      accessibilityLabel={label ?? children}
      accessibilityState={{ disabled }}
      disabled={disabled}
      testID={testID}
      onPress={onPress}
      className={`min-h-[44px] justify-center rounded-full bg-fill-strong px-[18px] ${className}`}
    >
      <Text className={`text-body ${strong} ${disabled ? "text-fg-disabled" : "text-fg"}`}>
        {children}
      </Text>
    </Press>
  );
}

/** From Home to elsewhere, quieter than an answer. */
export function CardWaysOut({ place }: { readonly place: DecisionCardPlace }) {
  if (place.kind !== "home") return null;
  return (
    <View className="-mx-2 -mb-2 mt-1.5 flex-row justify-between">
      <CardQuietButton onPress={place.onLater}>Later</CardQuietButton>
      {place.bot && <CardQuietButton onPress={place.onOpenChat}>Open chat</CardQuietButton>}
    </View>
  );
}

/** Plain words under the answers. */
export function CardQuietButton({
  disabled = false,
  testID,
  onPress,
  children,
}: {
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
  readonly onPress: () => void;
  readonly children: string;
}) {
  const android = useMobilePlatform() === "android";
  return (
    <Press
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      testID={testID}
      onPress={onPress}
      className={`${android ? "min-h-[48px]" : "min-h-[44px]"} items-center justify-center px-2`}
    >
      <Text
        className={`text-callout font-medium ${disabled ? "text-fg-disabled" : "text-fg-muted"}`}
      >
        {children}
      </Text>
    </Press>
  );
}

/**
 * Settled: one line in the conversation. It opens the card again, without its buttons. An answer comes before what was
 * asked; a result is named first, and how it ended stands at the right.
 */
export function SettledLineButton({
  line: { result, note, done },
  title,
  expanded,
  onToggle,
}: {
  readonly line: SettledLine;
  readonly title: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const colors = useThemeColors();
  const words = note === undefined ? [title, result] : [result, title, note];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={words.join(", ")}
      onPress={onToggle}
      className="min-h-[48px] flex-row items-center gap-2 px-[16px] active:opacity-70"
    >
      {done && <VerdictMark verdict="met" size={16} />}
      <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-2 py-1.5">
        {note !== undefined && (
          <Text numberOfLines={1} className="max-w-[50%] text-body font-medium text-fg-muted">
            {result}
          </Text>
        )}
        {/* A long note goes under it. */}
        <Text numberOfLines={1} className="min-w-[45%] flex-1 text-body text-fg-muted">
          {title}
        </Text>
        <Text className="text-label text-fg-muted">{note ?? result}</Text>
      </View>
      <Icon
        accessible={false}
        name={expanded ? "chevron-down" : "chevron-forward"}
        size={12}
        color={colors.fgSubtle}
      />
    </Pressable>
  );
}
