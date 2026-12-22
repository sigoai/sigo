import { View } from "nsh";

import { Icon } from "./Icon.tsx";

export interface BotAvatarProps {
  /** Accent tone, `1..5`. */
  readonly tone: number;
  /** Paused or offline Bot. */
  readonly muted?: boolean;
  /** `"sm"` (16px, Inbox rows) or `"md"` (18px, sidebar rows, default). */
  readonly size?: "sm" | "md";
  readonly testID?: string;
}

function toneClass(tone: number, muted: boolean): string {
  if (muted) return "bg-fg-subtle";
  if (tone === 1) return "bg-fg-bot-1";
  if (tone === 2) return "bg-fg-bot-2";
  if (tone === 3) return "bg-fg-bot-3";
  if (tone === 4) return "bg-fg-bot-4";
  return "bg-fg-bot-5";
}

/** Bot avatar of the sidebar and Inbox. Decorative: the row next to it names the Bot. */
export function BotAvatar(props: BotAvatarProps) {
  return (
    <View
      {...(props.testID !== undefined && { testID: props.testID })}
      class={`${props.size === "sm" ? "w-[16px] h-[16px]" : "w-[18px] h-[18px]"} shrink-0 rounded-(--radius-capsule) items-center justify-center ${toneClass(props.tone, props.muted ?? false)}`}
    >
      <Icon name="bot" size="xs" tone="on-accent" />
    </View>
  );
}
