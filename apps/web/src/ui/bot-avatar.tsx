import {
  BOT_BEAT_PICTURES,
  botBeatDelay,
  botHalftonePath,
  type BotAvatarTone,
} from "@sigo/bots/contract";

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
  md: { className: "size-12", gridSize: 11 },
  lg: { className: "size-16", gridSize: 11 },
} as const;

type BotAvatarSize = keyof typeof SIZE;

interface BotAvatarProps {
  /** Deterministic halftone seed (1..9999). */
  seed: number;
  /** Accent tone index mapping to `--fg-bot-1` .. `--fg-bot-5`. */
  tone: BotAvatarTone;
  /** Visual diameter: `xs` (16px Inbox), `sm` (22px sidebar/pill), `md` (48px New Bot dialog), `lg` (64px Bot home). */
  size?: BotAvatarSize;
  /** Desaturated state for paused or offline Bots. */
  muted?: boolean;
  /** Its dots close and open. Only where the mark stands for the Bot itself: its row in the sidebar and the name of its page. */
  working?: boolean;
  /** Its place in a list, so that the beat goes down the rows. */
  row?: number;
  className?: string;
}

/** Every mark counts from the start of the page, so a Bot that starts to work later keeps the beat of the others. */
function joinBeat(strip: SVGSVGElement | null) {
  for (const animation of strip?.getAnimations?.() ?? []) animation.startTime = 0;
}

/**
 * Deterministic halftone circle avatar for Bots (Decisions 0051, 0052, 0269).
 * Purely geometric dots colored with one semantic `--fg-bot-*` accent token; never cartoon or emoji icons.
 */
function BotAvatar({
  seed,
  tone,
  size = "sm",
  muted = false,
  working = false,
  row = 0,
  className,
}: BotAvatarProps) {
  const { className: sized, gridSize } = SIZE[size];
  const root = {
    "data-slot": "bot-avatar",
    "data-tone": tone,
    "data-muted": muted || undefined,
    "aria-hidden": true,
    className: cn("flex-none", sized, TONE[tone], muted && "opacity-45 grayscale", className),
  };
  if (!working || muted)
    return (
      <svg viewBox="0 0 24 24" {...root}>
        <path d={botHalftonePath(seed, gridSize)} className="fill-current" />
      </svg>
    );
  // All pictures lie side by side and are drawn once; only the strip moves (`.bot-beat`).
  return (
    <span {...root} data-working="true" className={cn("block overflow-hidden", root.className)}>
      <svg
        ref={joinBeat}
        viewBox={`0 0 ${24 * BOT_BEAT_PICTURES} 24`}
        className="bot-beat block h-full max-w-none"
        style={{
          width: `${BOT_BEAT_PICTURES * 100}%`,
          animationDelay: `${botBeatDelay(row)}ms`,
        }}
      >
        <path d={botHalftonePath(seed, gridSize, BOT_BEAT_PICTURES)} className="fill-current" />
      </svg>
    </span>
  );
}

export { BotAvatar };
export type { BotAvatarProps, BotAvatarSize };
