// What a Review, a failed Question and the changes left after Accept have in common on a phone (ReviewCard board,
// platform=ios and android).
import type { AskingBotView, SettledLine, TaskComputerView } from "@sigo/bots/contract";
import type { ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { BotAvatar } from "../../primitives/bot-avatar/BotAvatar.tsx";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";

/** Where the card is shown. A chat already says who asks and where (rule A1). */
export type DecisionCardPlace =
  | { readonly kind: "chat"; readonly onOpenTerminal?: (() => void) | undefined }
  | {
      /** The deck of `Needs you` on Home. */
      readonly kind: "home";
      readonly bot: AskingBotView | undefined;
      readonly computer: TaskComputerView;
      readonly onOpenChat: () => void;
      /** Puts the card at the end of the deck. It is not an answer. */
      readonly onLater: () => void;
    };

export function CardSurface({
  label,
  testID,
  children,
}: {
  readonly label: string;
  readonly testID: string;
  readonly children: ReactNode;
}) {
  const android = useMobilePlatform() === "android";
  return (
    <View
      testID={testID}
      accessibilityLabel={label}
      className={`${android ? "rounded-[24px]" : "rounded-[26px]"} bg-surface-card px-[18px] pb-[18px] pt-4`}
    >
      {children}
    </View>
  );
}

/** Who asks when that is not already on the screen, what it is, and since when. */
export function CardHeader({
  place,
  mark,
  what,
  waiting,
}: {
  readonly place: DecisionCardPlace;
  /** A word in color before the rest. */
  readonly mark?: "failed" | "guardrail" | undefined;
  readonly what: string | undefined;
  readonly waiting: string;
}) {
  return (
    <View className="flex-row items-center gap-2.5">
      {place.kind === "home" && place.bot && (
        <>
          <BotAvatar seed={place.bot.avatar.seed} tone={place.bot.avatar.tone} size="sm" />
          <Text className="text-body font-semibold text-fg">{place.bot.name}</Text>
        </>
      )}
      {mark === "failed" && <Text className="text-label font-semibold text-danger">Failed</Text>}
      {mark === "guardrail" && (
        <Text className="text-label font-semibold text-status-attention">Guardrail</Text>
      )}
      <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
        {what}
      </Text>
      <Text className="text-label text-fg-muted">{waiting}</Text>
    </View>
  );
}

export function CardTitle({ children }: { readonly children: string }) {
  const android = useMobilePlatform() === "android";
  return (
    <Text
      accessibilityRole="header"
      className={`mb-1 mt-3 text-title-lg text-fg ${android ? "font-medium" : "font-semibold"}`}
    >
      {children}
    </Text>
  );
}

export function CardLabel({ children }: { readonly children: string }) {
  return (
    <Text
      accessibilityRole="header"
      className="mb-0.5 mt-[18px] text-label font-medium text-fg-muted"
    >
      {children}
    </Text>
  );
}

export function CardText({ children }: { readonly children: ReactNode }) {
  return <Text className="text-callout text-fg-muted">{children}</Text>;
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
        className="max-h-60 min-h-[88px] rounded-[16px] bg-fill-regular px-4 py-3 text-callout text-fg"
      />
    </View>
  );
}

/** Full-width buttons under each other, the first one filled. */
export function CardActions({ children }: { readonly children: ReactNode }) {
  return <View className="mt-[18px] gap-2">{children}</View>;
}

export function CardButton({
  tone,
  disabled,
  onPress,
  children,
}: {
  readonly tone: "primary" | "secondary" | "ghost" | "destructive";
  readonly disabled?: boolean;
  readonly onPress: () => void;
  readonly children: string;
}) {
  return (
    <Button full variant={tone} disabled={disabled ?? false} onPress={onPress}>
      {children}
    </Button>
  );
}

/** A small button inside the card, next to what it is about. */
export function CardSmallButton({
  disabled = false,
  onPress,
  children,
}: {
  readonly disabled?: boolean;
  readonly onPress: () => void;
  readonly children: string;
}) {
  return (
    <Button
      variant="secondary"
      size="small"
      disabled={disabled}
      onPress={onPress}
      className="mt-2.5 self-start"
    >
      {children}
    </Button>
  );
}

/** Ways to elsewhere, quieter than an answer. Offline, a chat leads nowhere else. */
export function CardWaysOut({
  place,
  offline,
}: {
  readonly place: DecisionCardPlace;
  readonly offline: boolean;
}) {
  if (place.kind === "home")
    return (
      <View className="-mb-2 mt-1.5 flex-row justify-between">
        <QuietButton onPress={place.onLater}>Later</QuietButton>
        {place.bot && <QuietButton onPress={place.onOpenChat}>Open chat</QuietButton>}
      </View>
    );
  if (offline || !place.onOpenTerminal) return null;
  return (
    <View className="-mb-2 mt-1.5 flex-row justify-center">
      <QuietButton onPress={place.onOpenTerminal}>Open terminal</QuietButton>
    </View>
  );
}

function QuietButton({
  onPress,
  children,
}: {
  readonly onPress: () => void;
  readonly children: string;
}) {
  const android = useMobilePlatform() === "android";
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className={`${android ? "min-h-[48px]" : "min-h-[44px]"} justify-center px-2`}
    >
      <Text className="text-body text-fg-muted">{children}</Text>
    </Pressable>
  );
}

/** Settled: one line in the conversation. It opens the card again, without its buttons. */
export function SettledLineButton({
  line,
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
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={`${line.result}, ${title}, ${line.note}`}
      onPress={onToggle}
      className="min-h-[48px] flex-row items-center gap-2"
    >
      <Text className="text-body font-medium text-fg-muted">{line.result}</Text>
      <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
        {title}
      </Text>
      <Text className="text-label text-fg-muted">{line.note}</Text>
      <Icon
        accessible={false}
        name={expanded ? "chevron-down" : "chevron-forward"}
        size={12}
        color={colors.fgSubtle}
      />
    </Pressable>
  );
}

/** The marks of a verdict are neutral and differ in shape; red is for errors and for what needs you (rule A15). */
export function VerdictMark({
  verdict,
  size,
}: {
  readonly verdict: "met" | "not_met" | "not_verified";
  readonly size: number;
}) {
  const colors = useThemeColors();
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth={2.4}
      strokeLinejoin="round"
      accessible={false}
    >
      {verdict === "met" && (
        <Path d="M20 6 9 17l-5-5" stroke={colors.statusDone} strokeLinecap="round" />
      )}
      {verdict === "not_met" && (
        <>
          <Circle cx={12} cy={12} r={10} fill={colors.fg} />
          <Path d="M8.5 8.5l7 7M15.5 8.5l-7 7" stroke={colors.surfaceCard} strokeLinecap="round" />
        </>
      )}
      {verdict === "not_verified" && (
        <Circle cx={12} cy={12} r={8.5} stroke={colors.fg} strokeDasharray="3.5 3.2" />
      )}
    </Svg>
  );
}

/** How many lines a change adds and removes. */
export function LineCounts({
  added,
  removed,
}: {
  readonly added: number;
  readonly removed: number;
}) {
  return (
    <Text className="text-body">
      <Text className="text-fg-diff-added">+{added}</Text>{" "}
      <Text className="text-fg-diff-removed">
        {"\u2212"}
        {removed}
      </Text>
    </Text>
  );
}
