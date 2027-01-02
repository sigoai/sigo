// What stands above the message field opens upward from it and folds back into it (decision 0279). The field does not move.
import { useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import Animated, {
  FadeIn,
  FadeOut,
  LayoutAnimationConfig,
  useReducedMotion,
} from "react-native-reanimated";

import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";

const COMES = FadeIn.duration(motionDurations.words);
const GOES = FadeOut.duration(motionDurations.fade);

/** `height` is undefined while the content decides it. `moves` is false for the frame that only holds the old height. */
interface Size {
  readonly height: number | undefined;
  readonly moves: boolean;
}

const OWN_SIZE: Size = { height: undefined, moves: false };

/**
 * Moves only when `id` changes, which says what stands here; undefined is nothing. What grows by itself, such as a list
 * that a press opens, has its new height at once.
 */
export function Unfold({
  id,
  children,
}: {
  readonly id: string | undefined;
  readonly children: ReactNode;
}) {
  const still = useReducedMotion();
  const [shown, setShown] = useState(id);
  const [content, setContent] = useState<number>();
  const [size, setSize] = useState(OWN_SIZE);
  if (shown !== id) {
    setShown(id);
    if (!still && content !== undefined) setSize({ height: content, moves: false });
  }
  const held = size.height !== undefined;
  useEffect(() => {
    if (!held) return undefined;
    const timer = setTimeout(() => setSize(OWN_SIZE), motionDurations.unfold + 50);
    return () => clearTimeout(timer);
  }, [held, id]);

  return (
    <LayoutAnimationConfig skipEntering>
      <Animated.View
        testID="chat-unfold"
        style={{
          overflow: "hidden",
          height: size.height ?? "auto",
          transitionProperty: "height",
          transitionDuration: size.moves ? motionDurations.unfold : 0,
          transitionTimingFunction: motionEasings.settle,
        }}
      >
        <View
          // Out of the flow while it moves, or the height on the way would squeeze the content that decides it.
          className={held ? "absolute inset-x-0 top-0" : ""}
          onLayout={({ nativeEvent }) => {
            const { height } = nativeEvent.layout;
            setContent(height);
            if (held) setSize({ height, moves: true });
          }}
        >
          {id !== undefined && (
            <Animated.View key={id} entering={COMES} exiting={GOES}>
              {children}
            </Animated.View>
          )}
        </View>
      </Animated.View>
    </LayoutAnimationConfig>
  );
}
