import { Canvas, reduceMotion, token } from "nsh";

import { GLOW_HEIGHT, GLOW_SIDE, tabGlowDots } from "./dot-shapes.ts";

/** How long the light takes to go to the next tab. */
const LIGHT_MOVE_MS = 240;

/**
 * The dots around the front tab (`DeskShell.dc.html`, decision 0179): the halftone of the mark,
 * far along the upper and lower edge of the tab and short level with the names, so what is
 * written next to it stays clear. The dots stand still; when another tab comes to the front the
 * light moves there. One for each strip, under the tabs.
 */
export function TabLight(props: {
  /** Left edge and width of the front tab in the strip. */
  readonly x: number;
  readonly width: number;
  /** The first tab ends at the edge of its card, so its light is short at the left. */
  readonly first: boolean;
}) {
  return (
    <Canvas
      testID="tab-light"
      accessibilityElementsHidden
      class="absolute top-0 left-0"
      style={{
        pointerEvents: "none",
        opacity: 0.42,
        width: props.width + GLOW_SIDE * 2,
        height: GLOW_HEIGHT,
        translate: [props.x - GLOW_SIDE, 0],
        transitionProperty: "translate",
        transitionDuration: reduceMotion() ? 0 : LIGHT_MOVE_MS,
        transitionTimingFunction: "ease-out",
      }}
      draw={(cx, size) => {
        cx.fillStyle = token("fg");
        for (const dot of tabGlowDots(size.width - GLOW_SIDE * 2, props.first)) {
          cx.beginPath();
          cx.arc(GLOW_SIDE + dot.x, dot.y, dot.r, 0, Math.PI * 2);
          cx.fill();
        }
      }}
    />
  );
}
