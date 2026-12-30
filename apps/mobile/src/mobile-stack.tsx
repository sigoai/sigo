import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { useNativeHeaderConfig } from "./page-header/native-header-config.tsx";
import { PageHeaderSlotProvider, usePageHeaderSlotHost } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { ScreenModalOutlet } from "./page-header/screen-modal.tsx";
import { useBarInset } from "./page-header/use-bar-inset.ts";
import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import { ShellKeyboardAvoidingView } from "./ui/infra/keyboard/ShellKeyboardAvoidingView.tsx";

// Native push/pop stack for narrow mobile layouts (SIGO-616):
// Uses react-native-screens ScreenStack + ScreenStackItem directly so Sigo keeps its own
// unified navigation state (`mobile-navigation.ts`) while gaining native iOS/Android push/pop transitions and
// iOS left-edge interactive swipe-back. Native headers (SIGO-658, design decision 0126): the root item's header
// stays hidden because each tab page hosts its own pinned bar (`PageStack`), but it carries the active tab title
// so pushed details get the system back title; a detail entry with a `header` gets a visible native bar.

export interface MobileStackEntry {
  readonly key: string;
  readonly content: ReactNode;
  /**
   * First-frame native bar for this pushed page; omit to keep the bar hidden (page draws its own header). The page
   * can refine it once mounted through `usePageHeader` / `PageHeaderDeclaration` (`page-header-slot.tsx`).
   */
  readonly header?: PageHeader | undefined;
}

export function MobileScreenStack({
  root,
  rootTitle,
  rootSafeArea,
  screens,
  onDismiss,
}: {
  readonly root: ReactNode;
  /** Active root tab title (`Inbox` / `Bots` / `Computers`): the system back title of the first pushed detail. */
  readonly rootTitle: string;
  /**
   * Pad top and bottom safe areas on the root screen (signed out). Signed in, tab pages own the top inset through
   * their native bars and the HomeTabBar handles the bottom inset natively.
   */
  readonly rootSafeArea: boolean;
  readonly screens: readonly MobileStackEntry[];
  /** Syncs native interactive swipe-back dismissal back into JS navigation state (idempotent by key). */
  readonly onDismiss: (key: string) => void;
}) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const canvasStyle = { backgroundColor: colors.surfaceCanvas };
  const rootHeaderConfig = useNativeHeaderConfig(undefined, rootTitle);
  const rootInsetStyle = {
    paddingTop: rootSafeArea ? insets.top : 0,
    paddingBottom: rootSafeArea ? insets.bottom : 0,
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
        headerConfig={rootHeaderConfig}
        contentStyle={canvasStyle}
        gestureEnabled={false}
        fullScreenSwipeEnabled={false}
      >
        <View style={[styles.fill, canvasStyle, rootInsetStyle]}>
          <ShellKeyboardAvoidingView style={styles.fill}>{root}</ShellKeyboardAvoidingView>
        </View>
      </ScreenStackItem>

      {screens.map((screen) => (
        <DetailItem
          key={screen.key}
          screen={screen}
          canvasStyle={canvasStyle}
          insetStyle={detailInsetStyle}
          onDismiss={onDismiss}
        />
      ))}
      <ScreenModalOutlet />
    </ScreenStack>
  );
}

export function DetailItem({
  screen,
  canvasStyle,
  insetStyle,
  onDismiss,
  first = false,
}: {
  readonly screen: MobileStackEntry;
  readonly canvasStyle: { readonly backgroundColor: string };
  readonly insetStyle: {
    readonly paddingTop: number;
    readonly paddingBottom: number;
    readonly paddingLeft: number;
    readonly paddingRight: number;
  };
  readonly onDismiss: (key: string) => void;
  /** The first page beside the list on a wide screen: nothing is under it, and another one takes its place at once. */
  readonly first?: boolean;
}) {
  const colors = useThemeColors();
  // The host declares the bar from the first frame; the mounted page patches it (live terminal title, Bot name
  // capsule, `hidden` in landscape with the keyboard up) through `usePageHeader` (`page-header-slot.tsx`).
  const { header, slots } = usePageHeaderSlotHost(screen.header);
  const headerConfig = useNativeHeaderConfig(header);
  const ground =
    header?.ground === "terminal" ? { backgroundColor: colors.surfaceTerminal } : canvasStyle;
  const { barHeight, barVisible, contentBehindBar, barInset, onHeaderHeightChange } =
    useBarInset(header);
  // Content laid out below an opaque bar sits `barHeight` down the screen, but the shell KeyboardAvoidingView measures its
  // frame relative to its parent, so it needs the bar height as offset to avoid the keyboard fully.
  const keyboardOffset = barVisible && !contentBehindBar ? barHeight : 0;
  // With a visible native bar the header (and the library SafeAreaView on iOS 26+) owns the top inset.
  const contentInsetStyle = barVisible ? { ...insetStyle, paddingTop: 0 } : insetStyle;
  return (
    <ScreenStackItem
      screenId={screen.key}
      activityState={2}
      style={StyleSheet.absoluteFill}
      headerConfig={headerConfig}
      contentStyle={ground}
      stackPresentation="push"
      stackAnimation={first ? "none" : "default"}
      gestureEnabled={!first}
      // Explicit false is required on iOS 26+, where react-native-screens defaults fullScreenSwipeEnabled
      // to true and would otherwise compete with horizontal panning in wide terminals.
      fullScreenSwipeEnabled={false}
      hideKeyboardOnSwipe
      onDismissed={() => onDismiss(screen.key)}
      onHeaderHeightChange={onHeaderHeightChange}
    >
      <View style={[styles.fill, ground, contentInsetStyle]}>
        <ShellKeyboardAvoidingView style={styles.fill} keyboardVerticalOffset={keyboardOffset}>
          <PageHeaderSlotProvider
            slots={header === undefined ? undefined : slots}
            barInset={barInset}
          >
            {screen.content}
          </PageHeaderSlotProvider>
        </ShellKeyboardAvoidingView>
      </View>
    </ScreenStackItem>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
