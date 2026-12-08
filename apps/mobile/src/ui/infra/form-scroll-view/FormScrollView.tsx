// Scroll container for full-screen forms - scrolls focused inputs into view when the keyboard opens.
// Sigo does not include react-native-keyboard-controller: iOS uses RN's native
// `automaticallyAdjustKeyboardInsets`, while Android relies on window `adjustResize` + shell KeyboardAvoidingView.
// Two defaults live here: taps reach buttons directly while the keyboard is open, and dragging dismisses the keyboard.
import { Platform, ScrollView, View } from "react-native";

import { useHomeTabBottomInset } from "../../patterns/home-tab-bar/homeTabContext.ts";
import type { FormScrollViewProps } from "./formScrollViewProps.ts";

export function FormScrollView({ bottomOffset, children, ...props }: FormScrollViewProps) {
  const tabInset = useHomeTabBottomInset();
  // Preserves Berth's public contract; Sigo has no keyboard-controller, so bottom occlusion is handled by the shell.
  void bottomOffset;
  return (
    <ScrollView
      {...(Platform.OS === "ios" ? { automaticallyAdjustKeyboardInsets: true } : {})}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      {...props}
    >
      {children}
      {tabInset > 0 && <View accessible={false} style={{ height: tabInset }} />}
    </ScrollView>
  );
}
