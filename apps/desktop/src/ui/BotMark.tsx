import { Canvas, token } from "nsh";

import { botMarkDots } from "./dot-shapes.ts";

const BOT_TONES = ["fg-bot-1", "fg-bot-2", "fg-bot-3", "fg-bot-4", "fg-bot-5"] as const;
/** `lg` is the face of a Bot in its list, `md` stands alone, `sm` beside a time or a label. */
const SIZES = {
  sm: { box: "w-[14px] h-[14px]", scale: 14 / 24 },
  md: { box: "w-[17px] h-[17px]", scale: 17 / 24 },
  lg: { box: "w-6 h-6", scale: 1 },
} as const;

/**
 * The mark of a Bot: a disc of dots in its own color (`DeskShell.dc.html`), or gray (`null`) when
 * it is off. `seed` gives its pattern.
 */
export function BotMark(props: {
  readonly seed: number;
  readonly tone: number | null;
  readonly size?: keyof typeof SIZES;
}) {
  const size = () => SIZES[props.size ?? "md"];
  return (
    <Canvas
      class={`${size().box} shrink-0`}
      accessibilityElementsHidden
      draw={(cx) => {
        cx.fillStyle = token(
          props.tone === null ? "fg-subtle" : (BOT_TONES[props.tone - 1] ?? "fg-bot-5"),
        );
        const { scale } = size();
        for (const dot of botMarkDots(props.seed)) {
          cx.beginPath();
          cx.arc(dot.x * scale, dot.y * scale, dot.r * scale, 0, Math.PI * 2);
          cx.fill();
        }
      }}
    />
  );
}
