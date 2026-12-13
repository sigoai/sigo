// The shell's keyboard avoidance: pages lay out above the keyboard by RN's `KeyboardAvoidingView` (padding), which
// relays the page out once per keyboard change. Most pages want exactly that: forms, and the terminal view, whose PTY
// fit reads the resized frame (`terminal-keyboard-fit.ts`). A page that moves with the keyboard frame by frame itself
// (the Chat view, through react-native-keyboard-controller) claims the keyboard with `useOwnKeyboardAvoidance`, and the
// shell around it then stops padding, so the two never lift the same content twice.
// The shell keeps RN's view rather than keyboard-controller's: that one pads frame by frame, and a full-screen program
// in the terminal view fits its PTY to every layout, so it would be resized on each frame of the keyboard.
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { KeyboardAvoidingView, type StyleProp, type ViewStyle } from "react-native";

/** Registers one owner; returns its release. */
type ClaimKeyboard = () => () => void;

const KeyboardOwnerContext = createContext<ClaimKeyboard | undefined>(undefined);

export function ShellKeyboardAvoidingView({
  style,
  keyboardVerticalOffset,
  children,
}: {
  readonly style?: StyleProp<ViewStyle>;
  /** Distance from the top of the screen to this view's top, as `KeyboardAvoidingView` takes it. */
  readonly keyboardVerticalOffset?: number;
  readonly children: ReactNode;
}) {
  const [owners, setOwners] = useState(0);
  // Stable across renders so a page's claim effect never re-runs for a shell re-render.
  const [claim] = useState<ClaimKeyboard>(() => () => {
    setOwners((count) => count + 1);
    return () => setOwners((count) => count - 1);
  });
  return (
    <KeyboardOwnerContext value={claim}>
      <KeyboardAvoidingView
        behavior="padding"
        enabled={owners === 0}
        style={style}
        {...(keyboardVerticalOffset !== undefined && { keyboardVerticalOffset })}
      >
        {children}
      </KeyboardAvoidingView>
    </KeyboardOwnerContext>
  );
}

/**
 * While mounted, the nearest shell stops avoiding the keyboard: the caller moves its own content with it. A no-op
 * outside a shell (Gallery).
 */
export function useOwnKeyboardAvoidance() {
  const claim = useContext(KeyboardOwnerContext);
  // Layout effect: the claim lands before the first paint, so the shell never pads the page for one frame.
  useLayoutEffect(() => claim?.(), [claim]);
}
