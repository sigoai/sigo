// Conversation screen shell: persistent top banner + scroll area + bottom-pinned footer that rides the keyboard.
// The footer follows the keyboard frame by frame on the UI thread (react-native-keyboard-controller), so it moves with
// the keyboard as it opens, closes, and follows the finger in interactive dismissal; the page therefore claims the
// keyboard from the shell (`useOwnKeyboardAvoidance`). At rest the footer reaches down to the window's bottom edge,
// past the safe area the host pads around the page, because the footer pads that safe area itself.
// The list gets how far the footer reaches over it, on every frame, and `keyboardOffset`, how much of the keyboard it
// should not make room for, in the units of `KeyboardChatScrollView`'s `extraContentPadding` and `offset`.
import { useRef, useState, type ReactNode } from "react";
import { useWindowDimensions, View, type ViewInstance } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";

import { useOwnKeyboardAvoidance } from "../../infra/keyboard/ShellKeyboardAvoidingView.tsx";

/** Estimated footer height before the first layout measurement (roughly single-line pill + safe area). */
export const FOOTER_ESTIMATE = 102;

export interface ChatSurfaceLayout {
  /**
   * How far the footer reaches up over the list's bottom edge with the keyboard down: its measured height (on every
   * layout, including each frame of its own resize) less the part below the list, in the host's safe-area padding.
   */
  readonly footerOverlap: SharedValue<number>;
  /** How much of the keyboard's height the list does not make room for: the footer's `footerKeyboardInset`. */
  readonly keyboardOffset: number;
}

export function ChatSurface({
  banner,
  footer,
  footerKeyboardInset = 0,
  children,
}: {
  readonly banner?: ReactNode;
  readonly footer: ReactNode;
  /**
   * The part of the footer's own bottom padding that goes behind the keyboard when it is open (the composer pads a
   * safe area the keyboard covers anyway). Default 0: the footer's bottom edge rests on the keyboard.
   */
  readonly footerKeyboardInset?: number;
  readonly children: (layout: ChatSurfaceLayout) => ReactNode;
}) {
  useOwnKeyboardAvoidance();
  const footerHeight = useSharedValue(FOOTER_ESTIMATE);
  const { height: windowHeight } = useWindowDimensions();
  const area = useRef<ViewInstance>(null);
  // Hosts pad the bottom safe area around the page, so the surface may end above the window's bottom edge, where
  // the footer rests and the keyboard's height is measured from.
  const [bottomGap, setBottomGap] = useState(0);
  const footerOverlap = useDerivedValue(() => Math.max(0, footerHeight.value - bottomGap));
  const { height: keyboardHeight, progress } = useReanimatedKeyboardAnimation();
  // `height` is the keyboard's negative translation. The footer rises with it less the inset it sinks, phased in
  // with the keyboard's progress as the list scales its own lift, and never below the window edge (a short accessory
  // bar). It starts `bottomGap` below the surface, at the window's bottom edge.
  const lift = useAnimatedStyle(() => ({
    transform: [
      {
        translateY:
          bottomGap + Math.min(0, keyboardHeight.value + progress.value * footerKeyboardInset),
      },
    ],
  }));
  return (
    <View className="flex-1">
      {banner}
      <View
        ref={area}
        className="flex-1"
        onLayout={() =>
          area.current?.measureInWindow((_x, y, _width, height) =>
            setBottomGap(Math.max(0, Math.round(windowHeight - y - height))),
          )
        }
      >
        {children({ footerOverlap, keyboardOffset: footerKeyboardInset })}
        <Animated.View
          testID="chat-surface-footer"
          className="absolute inset-x-0 bottom-0"
          style={lift}
        >
          {/* No background: the footer brings its own, so the list shows through around its controls. */}
          <View onLayout={(event) => footerHeight.set(event.nativeEvent.layout.height)}>
            {footer}
          </View>
        </Animated.View>
      </View>
    </View>
  );
}
