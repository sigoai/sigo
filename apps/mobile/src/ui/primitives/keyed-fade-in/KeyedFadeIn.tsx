// Fade in when content changes by key: whenever `contentKey` changes, the subtree remounts and fades in.
// Entering animation only, no exiting animation; changing the key resets local state inside the subtree.
import type { ReactNode } from "react";
import Animated, { FadeIn } from "react-native-reanimated";

import { motionDurations } from "../../foundation/motionTokens.ts";

const CONTENT_FADE_IN = FadeIn.duration(motionDurations.fade);

export function KeyedFadeIn({
  contentKey,
  children,
}: {
  readonly contentKey: string;
  readonly children: ReactNode;
}) {
  return (
    <Animated.View key={contentKey} entering={CONTENT_FADE_IN} className="flex-1">
      {children}
    </Animated.View>
  );
}
