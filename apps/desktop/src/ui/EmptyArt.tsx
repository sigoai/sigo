import { colorScheme, createMotion, effect, Image, type ImageAsset, View } from "nsh";

import computerDark from "./assets/empty/computer-dark.svg";
import computerLight from "./assets/empty/computer-light.svg";
import markDark from "./assets/empty/mark-dark.svg";
import markLight from "./assets/empty/mark-light.svg";
import powerDark from "./assets/empty/power-dark.svg";
import powerLight from "./assets/empty/power-light.svg";
import terminalDark from "./assets/empty/terminal-dark.svg";
import terminalLight from "./assets/empty/terminal-light.svg";

export type EmptyArtShape = "mark" | "terminal" | "computer" | "power";

const ART: Readonly<Record<EmptyArtShape, Readonly<Record<"light" | "dark", ImageAsset>>>> = {
  mark: { light: markLight, dark: markDark },
  terminal: { light: terminalLight, dark: terminalDark },
  computer: { light: computerLight, dark: computerDark },
  power: { light: powerLight, dark: powerDark },
};

/** One breath of the mark, as slow as a sleeping light. */
const BREATH_MS = 4_800;

/**
 * The picture of an empty page (`EmptyArt.dc.html`, decision 0185): the halftone of the Sigo mark
 * in its own colors, with what the page is for in the place of the S. `pnpm brand:generate` writes
 * the files. Only the mark, on the very first page, breathes.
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
      class={
        props.shape === "mark"
          ? "w-[480px] h-[480px] -mt-[108px] -mb-[128px]"
          : "w-[184px] h-[184px]"
      }
      style={{ ...motion.style, pointerEvents: "none" }}
    >
      <Image src={ART[props.shape][colorScheme()]} class="w-full h-full" />
    </View>
  );
}
