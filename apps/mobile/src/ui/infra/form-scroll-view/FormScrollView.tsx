// Scroll container for full-screen forms - scrolls focused inputs into view when the keyboard opens.
// Forms do not use react-native-keyboard-controller (only the Chat view rides the keyboard frame by frame): iOS uses
// RN's native `automaticallyAdjustKeyboardInsets`, while Android relies on the shell KeyboardAvoidingView.
// Two defaults live here: taps reach buttons directly while the keyboard is open, and dragging dismisses the keyboard.
import { Platform, ScrollView, View } from "react-native";

import { useHomeTabBottomInset } from "../../patterns/home-tab-bar/homeTabContext.ts";
import type { FormScrollViewProps } from "./formScrollViewProps.ts";

export function FormScrollView({ bottomOffset, children, ...props }: FormScrollViewProps) {
  const tabInset = useHomeTabBottomInset();
  // Preserves Berth's public contract; bottom occlusion is handled by the shell KeyboardAvoidingView.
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
