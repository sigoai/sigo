import { Canvas, token, split } from "nsh";

import { type LightStep, movesWhile, useLight } from "./dot-motion.ts";
import { spaceMarkDots, type SpaceShape } from "./dot-shapes.ts";

/** The three state colors and what is close to them stay out. */
// oxlint-disable-next-line sigo/derive-from-schema -- Colors of a Space are unrelated to the status colors of Tasks.
export type SpaceColor = "label-blue" | "label-violet" | "label-teal" | "label-gray";

export interface SpaceIcon {
  readonly color: SpaceColor;
  readonly shape: SpaceShape;
}

const SIZE = 17;
const SCALE = SIZE / 24;

/**
 * The mark of a Space (`DeskShell.dc.html`, decisions 0179 and 0181): 3 by 3 dots. The light goes
 * left and right through it while an agent works in it.
 */
export function SpaceMark(props: {
  readonly icon: SpaceIcon;
  readonly working?: boolean;
  readonly testID?: string;
}) {
  const [passed] = split(props, ["testID"]);
  const moving = movesWhile(() => Boolean(props.working));
  const light = useLight(moving);
  return (
    <Canvas
      class="w-[17px] h-[17px] shrink-0"
      accessibilityElementsHidden
      {...passed}
      draw={(cx) => {
        cx.fillStyle = token(props.icon.color);
        const live = moving();
        spaceMarkDots(props.icon.shape).forEach((column, i) => {
          for (const dot of column) {
            const r = dot.r * SCALE;
            cx.beginPath();
            cx.arc(
              dot.x * SCALE,
              dot.y * SCALE,
              live ? light(i as LightStep, 0.6 * r, 0.85 * r, 1.2 * r) : r,
              0,
              Math.PI * 2,
            );
            cx.fill();
          }
        });
      }}
    />
  );
}
