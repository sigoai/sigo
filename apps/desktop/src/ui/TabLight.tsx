import { Canvas, colorScheme, reduceMotion } from "nsh";

import { LIGHT_HEIGHT, tabLightDots } from "./dot-shapes.ts";

/** How long the light takes to go to the next tab. */
const LIGHT_MOVE_MS = 240;
/** The light is so much shorter than the tab at each side. */
const INSET = 7;
/** Bottom of a tab, 26 high in the middle of the strip of 44 (`StripTab`). */
const TAB_BOTTOM = 35;
/** The colors of the mark from left to right, 22% towards white in dark, 8% towards ink in light. */
const COLORS = {
  dark: ["#7F85F3", "#A580F8", "#F070AF", "#53DDF2"],
  light: ["#555CDE", "#8156E4", "#DA448E", "#21C3DC"],
} as const;

/**
 * The light of the front tab (`TabLight.dc.html`, decision 0188): dots in the colors of the mark
 * between the tab and its card, no wider than the tab. They stand still; when another tab comes to
 * the front the light moves there. One for each strip.
 */
export function TabLight(props: {
  /** Left edge and width of the front tab in the strip. */
  readonly x: number;
  readonly width: number;
}) {
  return (
    <Canvas
      testID="tab-light"
      accessibilityElementsHidden
      class="absolute left-0"
      style={{
        pointerEvents: "none",
        top: TAB_BOTTOM,
        width: Math.max(0, props.width - INSET * 2),
        height: LIGHT_HEIGHT,
        translate: [props.x + INSET, 0],
        transitionProperty: "translate",
        transitionDuration: reduceMotion() ? 0 : LIGHT_MOVE_MS,
        transitionTimingFunction: "ease-out",
      }}
      draw={(cx, size) => {
        const colors = COLORS[colorScheme()];
        const fill = cx.createLinearGradient(0, 0, size.width, 0);
        for (const [i, color] of colors.entries())
          fill.addColorStop(i / (colors.length - 1), color);
        cx.fillStyle = fill;
        for (const dot of tabLightDots(size.width)) {
          cx.beginPath();
          cx.arc(dot.x, dot.y, dot.r, 0, Math.PI * 2);
          cx.fill();
        }
      }}
    />
  );
}
