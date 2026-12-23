import { Canvas, token } from "nsh";

import { type LightStep, movesWhile, useLight } from "./dot-motion.ts";
import { spaceMarkDots } from "./dot-shapes.ts";

/** Given out in turn. The three state colors and what is close to them stay out. */
const SPACE_COLORS = ["label-blue", "label-violet", "label-teal"] as const;
const SIZE = 17;
const SCALE = SIZE / 24;

/**
 * The mark of a Space (`DeskShell.dc.html`, decision 0179): 3 by 3 dots that grow towards one
 * corner. `index` gives its color and its corner. The light goes left and right through it while
 * an agent works in it.
 */
export function SpaceMark(props: {
  readonly index: number;
  readonly working?: boolean;
  readonly testID?: string;
}) {
  const moving = movesWhile(() => Boolean(props.working));
  const light = useLight(moving);
  return (
    <Canvas
      class="w-[17px] h-[17px] shrink-0"
      accessibilityElementsHidden
      {...(props.testID !== undefined && { testID: props.testID })}
      draw={(cx) => {
        cx.fillStyle = token(SPACE_COLORS[props.index % SPACE_COLORS.length] ?? "label-blue");
        const live = moving();
        spaceMarkDots(props.index).forEach((column, i) => {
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
