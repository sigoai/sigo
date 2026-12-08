import { botHalftonePath, type BotAvatarTone } from "@sigo/bots/contract";
import type * as React from "react";

import { cn } from "./lib/utils.ts";

const TONE = {
  1: "text-fg-bot-1",
  2: "text-fg-bot-2",
  3: "text-fg-bot-3",
  4: "text-fg-bot-4",
  5: "text-fg-bot-5",
} satisfies Record<BotAvatarTone, string>;

const SIZE = {
  xs: { className: "size-4", gridSize: 7 },
  sm: { className: "size-5.5", gridSize: 7 },
  md: { className: "size-12", gridSize: 9 },
  lg: { className: "size-16", gridSize: 11 },
} as const;

type BotAvatarSize = keyof typeof SIZE;

interface BotAvatarProps extends Omit<React.ComponentProps<"svg">, "children"> {
  /** Deterministic halftone seed (1..9999). */
  seed: number;
  /** Accent tone index mapping to `--fg-bot-1` .. `--fg-bot-5`. */
  tone: BotAvatarTone;
  /** Visual diameter: `xs` (16px Inbox), `sm` (22px sidebar/pill), `md` (48px New Bot dialog), `lg` (64px Bot home). */
  size?: BotAvatarSize;
  /** Desaturated state for paused or offline Bots. */
  muted?: boolean;
}

/**
 * Deterministic halftone circle avatar for Bots (Decisions 0051, 0052).
 * Purely geometric dots colored with one semantic `--fg-bot-*` accent token; never cartoon or emoji icons.
 */
function BotAvatar({
  seed,
  tone,
  size = "sm",
  muted = false,
  className,
  ...props
}: BotAvatarProps) {
  const spec = SIZE[size];
  const path = botHalftonePath(seed, spec.gridSize);
  return (
    <svg
      data-slot="bot-avatar"
      data-tone={tone}
      data-muted={muted || undefined}
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={cn(
        "flex-none",
        spec.className,
        TONE[tone],
        muted && "opacity-45 grayscale",
        className,
      )}
      {...props}
    >
      <path d={path} className="fill-current" />
    </svg>
  );
}

export { BotAvatar };
export type { BotAvatarProps, BotAvatarSize };
