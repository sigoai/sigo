// Rows that slide to their new place when their order changes, while new ones come in softly (decision 0279). What is there
// first does not move, and with reduced motion nothing does.
import { Children, isValidElement, type ReactNode } from "react";
import Animated, { FadeIn, LayoutAnimationConfig, LinearTransition } from "react-native-reanimated";

import { motionDurations, motionWorkletEasings } from "../../foundation/motionTokens.ts";

const COMES = FadeIn.duration(motionDurations.words);
const SLIDES = LinearTransition.duration(motionDurations.rowSlide).easing(
  motionWorkletEasings.settle,
);

/** Each child needs a key of its own, which it keeps wherever it goes. */
export function SlidingRows({ children }: { readonly children: ReactNode }) {
  return (
    <LayoutAnimationConfig skipEntering>
      {Children.map(
        children,
        (row) =>
          isValidElement(row) && (
            <Animated.View key={row.key} entering={COMES} layout={SLIDES}>
              {row}
            </Animated.View>
          ),
      )}
    </LayoutAnimationConfig>
  );
}
