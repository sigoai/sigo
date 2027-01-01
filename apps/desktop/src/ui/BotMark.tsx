import { Canvas, token } from "nsh";

import { CLOSE_POINTS, movesWhile, useBotBeat } from "./dot-motion.ts";
import { botMarkDots } from "./dot-shapes.ts";

const BOT_TONES = ["fg-bot-1", "fg-bot-2", "fg-bot-3", "fg-bot-4", "fg-bot-5"] as const;
/** `md` stands alone, `sm` beside a time or a label. */
const SIZES = {
  sm: { box: "w-[14px] h-[14px]", scale: 14 / 24 },
  md: { box: "w-[20px] h-[20px]", scale: 20 / 24 },
} as const;

/**
 * The mark of a Bot: a disc of dots in its own color (`MarkIcon.dc.html`, decision 0269), or gray (`null`) when it is
 * off. `seed` gives its pattern. While the Bot works its dots close and open, on one beat with all others; say so
 * only where the mark stands for the Bot itself. `row` is its place in a list.
 */
export function BotMark(props: {
  readonly seed: number;
  readonly tone: number | null;
  readonly size?: keyof typeof SIZES;
  readonly working?: boolean;
  readonly row?: number;
}) {
  const size = () => SIZES[props.size ?? "md"];
  const moving = movesWhile(() => Boolean(props.working));
  const sized = useBotBeat(moving, () => props.row ?? 0);
  return (
    <Canvas
      class={`${size().box} shrink-0`}
      accessibilityElementsHidden
      draw={(cx) => {
        cx.fillStyle = token(
          props.tone === null ? "fg-subtle" : (BOT_TONES[props.tone - 1] ?? "fg-bot-5"),
        );
        const { scale } = size();
        const closing = moving() ? CLOSE_POINTS.map((at) => botMarkDots(props.seed, at)) : null;
        botMarkDots(props.seed).forEach((dot, i) => {
          const r = closing
            ? sized(closing.map((dots) => (dots[i]?.r ?? 0) * scale))
            : dot.r * scale;
          cx.beginPath();
          cx.arc(dot.x * scale, dot.y * scale, r, 0, Math.PI * 2);
          cx.fill();
        });
      }}
    />
  );
}
