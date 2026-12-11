import type { ReactNode } from "react";
import { KeyboardAvoidingView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { useThemeColors } from "./platform/theme/useThemeColors.ts";

// Native push/pop stack for narrow mobile layouts (SIGO-616):
// Uses react-native-screens ScreenStack + ScreenStackItem directly so Sigo keeps its own
// unified navigation state (`mobile-navigation.ts`) and custom headers while gaining native
// iOS/Android push/pop transitions and iOS left-edge interactive swipe-back.

const HIDDEN_HEADER_CONFIG = { hidden: true } as const;

export interface MobileStackEntry {
  readonly key: string;
  readonly content: ReactNode;
}

export function MobileScreenStack({
  root,
  rootBottomSafeArea,
  screens,
  onDismiss,
}: {
  readonly root: ReactNode;
  /** Apply bottom safe area on the root screen when signed out; signed-in HomeTabBar handles bottom inset natively. */
  readonly rootBottomSafeArea: boolean;
  readonly screens: readonly MobileStackEntry[];
  /** Syncs native interactive swipe-back dismissal back into JS navigation state (idempotent by key). */
  readonly onDismiss: (key: string) => void;
}) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const canvasStyle = { backgroundColor: colors.surfaceCanvas };
  const rootInsetStyle = {
    paddingTop: insets.top,
    paddingBottom: rootBottomSafeArea ? insets.bottom : 0,
    paddingLeft: insets.left,
    paddingRight: insets.right,
  };
  const detailInsetStyle = {
    paddingTop: insets.top,
    paddingBottom: insets.bottom,
    paddingLeft: insets.left,
    paddingRight: insets.right,
  };

  return (
    <ScreenStack style={[styles.fill, canvasStyle]}>
      <ScreenStackItem
        key="root"
        screenId="root"
        activityState={2}
        style={StyleSheet.absoluteFill}
        headerConfig={HIDDEN_HEADER_CONFIG}
        contentStyle={canvasStyle}
        gestureEnabled={false}
        fullScreenSwipeEnabled={false}
      >
        <View style={[styles.fill, canvasStyle, rootInsetStyle]}>
          <KeyboardAvoidingView behavior="padding" style={styles.fill}>
            {root}
          </KeyboardAvoidingView>
        </View>
      </ScreenStackItem>

      {screens.map((screen) => (
        <ScreenStackItem
          key={screen.key}
          screenId={screen.key}
          activityState={2}
          style={StyleSheet.absoluteFill}
          headerConfig={HIDDEN_HEADER_CONFIG}
          contentStyle={canvasStyle}
          stackPresentation="push"
          stackAnimation="default"
          gestureEnabled
          // Explicit false is required on iOS 26+, where react-native-screens defaults fullScreenSwipeEnabled
          // to true and would otherwise compete with horizontal panning in wide terminals.
          fullScreenSwipeEnabled={false}
          hideKeyboardOnSwipe
          onDismissed={() => onDismiss(screen.key)}
        >
          <View style={[styles.fill, canvasStyle, detailInsetStyle]}>
            <KeyboardAvoidingView behavior="padding" style={styles.fill}>
              {screen.content}
            </KeyboardAvoidingView>
          </View>
        </ScreenStackItem>
      ))}
    </ScreenStack>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
