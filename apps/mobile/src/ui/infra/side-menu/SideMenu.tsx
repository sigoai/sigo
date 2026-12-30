// What stands behind the first pages of the phone (board IOSSpaces): a swipe to the right anywhere on the page carries
// it aside with the finger and shows the menu. Android has the drawer of Material, which comes over the page.
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { BackHandler, Keyboard, StyleSheet, useWindowDimensions, View } from "react-native";
import DrawerLayout, {
  DrawerKeyboardDismissMode,
  DrawerLockMode,
  DrawerState,
  DrawerType,
  type DrawerLayoutMethods,
} from "react-native-gesture-handler/ReanimatedDrawerLayout";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";

import { useMobilePlatform, useResolvedTheme } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { SideMenuHoldContext } from "./sideMenuHold.ts";

const WIDTH = 322;
/** What stays in sight of the page, to tap or to pull back. */
const PAGE_LEFT = 53;
const RADIUS = 46;
/** Under the 10 of a list row, so a swipe to the right is the menu's. */
const STARTS_AT = 8;

export interface SideMenuMethods {
  readonly open: () => void;
  readonly close: () => void;
}

export function SideMenu({
  ref,
  menu,
  locked = false,
  children,
  testID,
}: {
  readonly ref?: Ref<SideMenuMethods>;
  readonly menu: ReactNode;
  /** The page has no menu now: a swipe does nothing. */
  readonly locked?: boolean;
  readonly children: ReactNode;
  readonly testID: string;
}) {
  const drawer = useRef<DrawerLayoutMethods>(null);
  const [open, setOpen] = useState(false);
  const [holds, setHolds] = useState(0);
  const { width } = useWindowDimensions();
  const colors = useThemeColors();
  const android = useMobilePlatform() === "android";
  const ground = colors.surfaceSidebar ?? colors.surfaceGrouped;

  useImperativeHandle(
    ref,
    () => ({
      open: () => {
        Keyboard.dismiss();
        drawer.current?.openDrawer();
      },
      close: () => drawer.current?.closeDrawer(),
    }),
    [],
  );
  useEffect(() => {
    if (!open) return undefined;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      drawer.current?.closeDrawer();
      return true;
    });
    return () => back.remove();
  }, [open]);

  return (
    <SideMenuHoldContext value={setHolds}>
      <DrawerLayout
        ref={drawer}
        drawerType={android ? DrawerType.FRONT : DrawerType.BACK}
        drawerWidth={Math.min(WIDTH, width - PAGE_LEFT)}
        edgeWidth={width}
        minSwipeDistance={STARTS_AT}
        overlayColor={android ? colors.fillScrim : "transparent"}
        drawerBackgroundColor={ground}
        rootContainerStyle={{ backgroundColor: ground }}
        drawerLockMode={
          !open && (locked || holds > 0) ? DrawerLockMode.LOCKED_CLOSED : DrawerLockMode.UNLOCKED
        }
        keyboardDismissMode={DrawerKeyboardDismissMode.ON_DRAG}
        onDrawerStateChanged={(state, willShow) => {
          if (state !== DrawerState.DRAGGING) setOpen(willShow);
        }}
        renderNavigationView={() => (
          // It stands behind the page all the time, where a screen reader would still find it.
          <View
            style={styles.fill}
            accessibilityElementsHidden={!open}
            importantForAccessibility={open ? "yes" : "no-hide-descendants"}
            onAccessibilityEscape={() => drawer.current?.closeDrawer()}
            testID={testID}
          >
            {menu}
          </View>
        )}
      >
        {(progress) =>
          android || !progress ? children : <Page progress={progress}>{children}</Page>
        }
      </DrawerLayout>
    </SideMenuHoldContext>
  );
}

/** The page as a card: round, with a thin edge, and darker over a dark ground. */
function Page({
  progress,
  children,
}: {
  readonly progress: SharedValue<number>;
  readonly children: ReactNode;
}) {
  const colors = useThemeColors();
  const dark = useResolvedTheme() === "dark";
  // Round from the first step: the corners of the screen hide the change.
  const corners = useAnimatedStyle(() => ({ borderRadius: progress.value > 0 ? RADIUS : 0 }));
  const veil = useAnimatedStyle(() => ({ opacity: progress.value }));
  return (
    <Animated.View
      style={[
        styles.fill,
        corners,
        { boxShadow: `0px 0px 0px 0.5px ${colors.line}, 0px 0px 40px rgba(0,0,0,0.1)` },
      ]}
    >
      <Animated.View style={[styles.fill, styles.clip, corners]}>
        {children}
        {dark && <Animated.View pointerEvents="none" style={[styles.veil, veil]} />}
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  clip: { overflow: "hidden" },
  veil: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.35)" },
});
