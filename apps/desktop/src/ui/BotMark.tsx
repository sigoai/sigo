import { Canvas, token } from "nsh";

import { botMarkDots } from "./dot-shapes.ts";

const BOT_TONES = ["fg-bot-1", "fg-bot-2", "fg-bot-3", "fg-bot-4", "fg-bot-5"] as const;
const SIZE = 17;

/**
 * The mark of a Bot: a disc of dots in its own color (`DeskShell.dc.html`), or gray (`null`) when
 * it is off. `seed` gives its pattern.
 */
export function BotMark(props: {
  readonly seed: number;
  readonly tone: number | null;
  /** 17 unless it stands in a line of small text. */
  readonly size?: 14 | 17;
}) {
  const scale = () => (props.size ?? SIZE) / 24;
  return (
    <Canvas
      class={`${props.size === 14 ? "w-[14px] h-[14px]" : "w-[17px] h-[17px]"} shrink-0`}
      accessibilityElementsHidden
      draw={(cx) => {
        cx.fillStyle = token(
          props.tone === null ? "fg-subtle" : (BOT_TONES[props.tone - 1] ?? "fg-bot-5"),
        );
        for (const dot of botMarkDots(props.seed)) {
          cx.beginPath();
          cx.arc(dot.x * scale(), dot.y * scale(), dot.r * scale(), 0, Math.PI * 2);
          cx.fill();
        }
      }}
    />
  );
}
