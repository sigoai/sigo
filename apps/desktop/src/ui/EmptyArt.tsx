import { createMotion, effect, Image, type ImageAsset, View } from "nsh";

import computerSvg from "./assets/empty/computer.svg";
import markSvg from "./assets/empty/mark.svg";
import terminalSvg from "./assets/empty/terminal.svg";

export type EmptyArtShape = "mark" | "terminal" | "computer";

const ART: Readonly<Record<EmptyArtShape, ImageAsset>> = {
  mark: markSvg,
  terminal: terminalSvg,
  computer: computerSvg,
};

/** One breath of the mark, as slow as a sleeping light. */
const BREATH_MS = 4_800;

/**
 * The picture of an empty page (`EmptyArt.dc.html`, decision 0179): the halftone of the Sigo mark
 * with what the page is for in the place of the S. The files are the board's own dots. Only the
 * mark, on the very first page, breathes.
 */
export function EmptyArt(props: {
  readonly shape: EmptyArtShape;
  /** The page is on screen. */
  readonly active?: boolean;
}) {
  const motion = createMotion();
  effect(() => {
    if (props.shape !== "mark" || props.active === false) return;
    void motion.play({
      keyframes: { opacity: [1, 0.78, 1], scale: [1, 0.985, 1] },
      duration: BREATH_MS,
      easing: "easeInOut",
      iterations: "infinite",
      frameRate: 30,
    });
    return () => motion.stop();
  });
  return (
    <View
      accessibilityElementsHidden
      class={props.shape === "mark" ? "w-80 h-80 -mt-[72px] -mb-[84px]" : "w-28 h-28"}
      style={{ ...motion.style, pointerEvents: "none" }}
    >
      <Image src={ART[props.shape]} class="w-full h-full tint-fg" />
    </View>
  );
}
