// Maps a platform-neutral `PageHeader` to react-native-screens `ScreenStackHeaderConfig` props (design decision 0126).
// Stack hosts (`PageStack`, `MobileScreenStack`) are the only callers; pages describe headers, never native props.
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import {
  SearchBar,
  ScreenStackHeaderCenterView,
  ScreenStackHeaderLeftView,
  ScreenStackHeaderRightView,
  ScreenStackHeaderSearchBarView,
  type HeaderBarButtonItem,
  type HeaderBarButtonItemMenuAction,
  type ScreenStackHeaderConfigProps,
} from "react-native-screens";

import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
// Deep imports (not `../ui/index.ts`) keep the mapping real in shell tests that replace the ui entrypoint with hosts.
import { ICON_SF_SYMBOLS } from "../ui/foundation/iconName.ts";
import { supportsLiquidGlass } from "../ui/foundation/liquidGlass.ts";
import { Menu } from "../ui/patterns/menu/Menu.tsx";
import { IconButton } from "../ui/primitives/icon-button/IconButton.tsx";
import { Icon } from "../ui/primitives/icon/Icon.tsx";
import type { PageHeader, PageHeaderItem, PageHeaderMenuAction } from "./page-header.ts";

/** Inputs the mapping depends on besides the description itself; injected so tests can pin each platform. */
export interface NativeHeaderEnvironment {
  readonly platform: "ios" | "android";
  /** iOS 26+: transparent bar over Liquid Glass and the system scroll edge effect. */
  readonly liquidGlass: boolean;
  readonly colors: {
    readonly fg: string;
    /** The dot of a marked button. */
    readonly statusDone: string;
    /** Tint of confirm (`done`) items. */
    readonly accent: string;
    readonly statusAttention: string;
    readonly surfaceCanvas: string;
    readonly surfaceCard: string;
    readonly surfaceGrouped: string;
    readonly surfaceTerminal: string;
  };
}

/** Hidden native header that still carries a title, so the next pushed page gets it as the system back title. */
export function hiddenHeaderConfig(title?: string): ScreenStackHeaderConfigProps {
  return title === undefined ? { hidden: true } : { hidden: true, title };
}

const PAD = Platform.OS === "ios" && Platform.isPad;

function iosMenuAction(action: PageHeaderMenuAction): HeaderBarButtonItemMenuAction {
  return {
    type: "action",
    title: action.title,
    onPress: action.onPress,
    ...(action.subtitle !== undefined && { subtitle: action.subtitle }),
    ...(action.icon !== undefined && {
      icon: { type: "sfSymbol", name: ICON_SF_SYMBOLS[action.icon] },
    }),
    ...(action.checked !== undefined && { state: action.checked ? "on" : "off" }),
    ...(action.disabled === true && { disabled: true }),
    ...(action.destructive === true && { destructive: true }),
  };
}

function iosBarItem(item: PageHeaderItem, env: NativeHeaderEnvironment): HeaderBarButtonItem {
  const shared = {
    accessibilityLabel: item.accessibilityLabel,
    ...(item.title !== undefined && { title: item.title }),
    ...(item.icon !== undefined && {
      icon: { type: "sfSymbol" as const, name: ICON_SF_SYMBOLS[item.icon] },
    }),
    ...(item.disabled === true && { disabled: true }),
    // A circle for each, and not one pill for neighbors.
    ...(item.glass === false ? { hidesSharedBackground: true } : { sharesBackground: false }),
  };
  if (item.kind === "button") {
    return {
      ...shared,
      type: "button",
      onPress: item.onPress,
      ...(item.image !== undefined && {
        icon: { type: "templateSource" as const, templateSource: item.image },
      }),
      ...(item.waits === true && {
        // An empty badge of the system is a ball of 18, so the dot is a letter on no ground.
        // shortcut: VoiceOver stops at that letter after the button; an own badge view would be silent.
        badge: {
          value: "\u25cf",
          style: {
            color: env.colors.statusAttention,
            backgroundColor: "transparent",
            // oxlint-disable-next-line sigo/shell-visual-literal -- the size of the dot, not of a text
            fontSize: 14,
          },
        },
      }),
      // Confirm items carry the accent. iOS 26+ draws them as the native plain glass capsule (board IOSSettings),
      // since the system `done` style there is a filled prominent capsule; below 26 `done` is the bold label.
      ...(item.variant === "done" && {
        variant: env.liquidGlass ? ("plain" as const) : ("done" as const),
        tintColor: env.colors.accent,
      }),
      // A badge without words is a dot.
      ...(item.mark === "done" && {
        badge: { value: "", style: { backgroundColor: env.colors.statusDone } },
      }),
    };
  }
  const selection = item.actions.some((action) => action.checked !== undefined);
  const group = item.leadingSelection && {
    type: "submenu" as const,
    title: "",
    displayInline: true,
    singleSelection: true,
    preferredElementSize: "medium",
    items: item.leadingSelection.map((action) => ({
      ...iosMenuAction(action),
      ...(action.checked === true && { keepsMenuPresented: true }),
    })),
  };
  return {
    ...shared,
    type: "menu",
    menu: {
      ...(item.menuTitle !== undefined && { title: item.menuTitle }),
      ...(selection && { singleSelection: true }),
      items: [
        ...(group ? [group] : []),
        ...item.actions.map(iosMenuAction),
        ...(item.trailingActions?.length
          ? [
              {
                type: "submenu" as const,
                title: "",
                displayInline: true,
                items: item.trailingActions.map(iosMenuAction),
              },
            ]
          : []),
        ...(item.footer
          ? [
              {
                type: "submenu" as const,
                title: "",
                displayInline: true,
                items: [
                  iosMenuAction({ ...item.footer, disabled: true, onPress: () => undefined }),
                ],
              },
            ]
          : []),
      ],
    },
  };
}

/** Android top app bar item: icon button or text button; menus open the ChoiceSheet fallback. */
function AndroidBarItem({ item }: { readonly item: PageHeaderItem }) {
  const colors = useThemeColors();
  const trigger =
    item.icon !== undefined && item.kind === "menu" ? (
      // Purely visual: `Menu` is the touch target, and a pressable icon inside it would swallow the tap.
      <View style={styles.menuIcon}>
        <Icon name={item.icon} size={20} color={colors.fg} accessible={false} />
      </View>
    ) : item.icon !== undefined ? (
      <IconButton
        name={item.icon}
        tone="strong"
        accessibilityLabel={item.accessibilityLabel}
        {...(item.kind === "button" && { onPress: item.onPress })}
        {...(item.disabled === true && { disabled: true })}
        {...(item.kind === "button" && item.testID !== undefined && { testID: item.testID })}
      />
    ) : (
      <Text className="text-body font-semibold text-fg">{item.title}</Text>
    );
  if (item.kind === "button" && item.icon === undefined) {
    // Text button (e.g. Settings `Done`): the label itself is the touch target.
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={item.accessibilityLabel}
        onPress={item.onPress}
        hitSlop={8}
        style={styles.textButton}
        {...(item.disabled === true && { disabled: true, accessibilityState: { disabled: true } })}
        {...(item.testID !== undefined && { testID: item.testID })}
      >
        {trigger}
      </Pressable>
    );
  }
  if (item.kind === "button" && item.mark === undefined) return trigger;
  if (item.kind === "button")
    return (
      <View>
        {trigger}
        <View
          pointerEvents="none"
          testID={`${item.testID ?? "page-header"}-mark`}
          style={styles.mark}
          className="size-2 rounded-full bg-status-done"
        />
      </View>
    );
  // A sheet row has no disabled look, so an action that cannot run now is left out.
  const actions = [...item.actions, ...(item.trailingActions ?? [])].filter(
    (action) => action.disabled !== true,
  );
  const checked = actions.findIndex((action) => action.checked === true);
  return (
    <Menu
      title={item.menuTitle ?? item.accessibilityLabel}
      accessibilityLabel={item.accessibilityLabel}
      testID={item.testID ?? menuTestID(item.accessibilityLabel)}
      options={actions.map((action, index) => ({
        value: String(index),
        label: action.title,
        ...(action.testID !== undefined && { testID: action.testID }),
      }))}
      // No checked row: a command list, or a selection menu with nothing selected, shows no checkmark.
      {...(checked !== -1 && { value: String(checked) })}
      onSelect={(value) => actions[Number(value)]?.onPress()}
    >
      {trigger}
    </Menu>
  );
}

/** Fallback anchor for a menu without a testID, unique per bar because labels key the bar items. */
function menuTestID(accessibilityLabel: string): string {
  const slug = accessibilityLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `page-header-menu-${slug}`;
}

function AndroidBarItems({ items }: { readonly items: readonly PageHeaderItem[] }) {
  return (
    <View style={styles.items}>
      {items.map((item) => (
        <AndroidBarItem key={item.accessibilityLabel} item={item} />
      ))}
    </View>
  );
}

function headerChildren(header: PageHeader, env: NativeHeaderEnvironment) {
  const android = env.platform === "android";
  return (
    <>
      {android && (header.lead !== undefined || (header.left?.length ?? 0) > 0) && (
        <ScreenStackHeaderLeftView>
          <View style={styles.items}>
            {header.lead}
            <AndroidBarItems items={header.left ?? []} />
          </View>
        </ScreenStackHeaderLeftView>
      )}
      {!android && (header.lead ?? header.leadingView) !== undefined && (
        <ScreenStackHeaderLeftView hidesSharedBackground>
          {header.lead === undefined && !PAD ? (
            header.leadingView
          ) : (
            <View style={[styles.items, header.lead === undefined && styles.first]}>
              {header.lead}
              {header.leadingView}
            </View>
          )}
        </ScreenStackHeaderLeftView>
      )}
      {header.titleView !== undefined && (
        <ScreenStackHeaderCenterView>{header.titleView}</ScreenStackHeaderCenterView>
      )}
      {android && header.right !== undefined && header.right.length > 0 && (
        <ScreenStackHeaderRightView>
          <AndroidBarItems items={header.right} />
        </ScreenStackHeaderRightView>
      )}
      {header.search !== undefined && (
        <ScreenStackHeaderSearchBarView>
          <SearchBar
            placeholder={header.search.placeholder}
            onChangeText={(event) => header.search?.onChangeText(event.nativeEvent.text)}
            {...(header.search.onCancel !== undefined && {
              onCancelButtonPress: header.search.onCancel,
              // Android: closing the toolbar search (back arrow) is the cancel gesture.
              onClose: header.search.onCancel,
            })}
            placement={header.search.inTabBar ? "automatic" : "stacked"}
            hideWhenScrolling={header.search.hideWhenScrolling ?? true}
            allowToolbarIntegration={header.search.inTabBar ?? false}
          />
        </ScreenStackHeaderSearchBarView>
      )}
    </>
  );
}

function hasChildren(header: PageHeader, env: NativeHeaderEnvironment): boolean {
  return (
    header.titleView !== undefined ||
    header.lead !== undefined ||
    (env.platform === "ios" && header.leadingView !== undefined) ||
    header.search !== undefined ||
    (env.platform === "android" &&
      ((header.left?.length ?? 0) > 0 || (header.right?.length ?? 0) > 0))
  );
}

function groundOf({ ground }: PageHeader, { colors }: NativeHeaderEnvironment) {
  if (ground === "terminal") return colors.surfaceTerminal;
  return ground === "grouped" ? colors.surfaceGrouped : colors.surfaceCanvas;
}

function iosAppearance(header: PageHeader, env: NativeHeaderEnvironment) {
  const large = header.titleMode === "large";
  const behind = header.contentBehindBar ?? true;
  // The bar and the page under it are one ground, without a line between them.
  if (!behind)
    return { translucent: false, hideShadow: true, backgroundColor: groundOf(header, env) };
  if (env.liquidGlass) {
    // iOS 26+: no custom bar background, so Liquid Glass and the `automatic` scroll edge effect are system-drawn.
    return {
      translucent: true,
      backgroundColor: "transparent",
      ...(large && { largeTitleBackgroundColor: "transparent", largeTitleHideShadow: true }),
    };
  }
  // iOS < 26: system opaque appearance; translucent keeps content under the bar so large titles collapse on scroll.
  return { translucent: true, ...(large && { largeTitleHideShadow: true }) };
}

export function nativeHeaderConfig(
  header: PageHeader,
  env: NativeHeaderEnvironment,
): ScreenStackHeaderConfigProps {
  if (header.hidden === true) return hiddenHeaderConfig(header.title);
  const shared: ScreenStackHeaderConfigProps = {
    hidden: false,
    title: header.title,
    color: env.colors.fg,
    ...(header.backTitle !== undefined && { backTitle: header.backTitle }),
    ...(header.hideBackButton === true && { hideBackButton: true }),
    ...(hasChildren(header, env) && { children: headerChildren(header, env) }),
  };
  if (env.platform === "android") {
    const scrolled = header.scrolled === true;
    return {
      ...shared,
      translucent: false,
      titleColor: env.colors.fg,
      // M3 top app bar: flat on canvas at rest, elevated (surface-card + shadow) once content scrolls under it.
      backgroundColor: scrolled ? env.colors.surfaceCard : groundOf(header, env),
      hideShadow: !scrolled,
    };
  }
  return {
    ...shared,
    largeTitle: header.titleMode === "large",
    ...(header.backTitleVisible === false && { backTitleVisible: false }),
    // Without this, a view on the left takes the place of the system back button on a pushed page.
    ...(header.leadingView !== undefined && { backButtonInCustomView: true }),
    ...iosAppearance(header, env),
    ...(header.left !== undefined &&
      header.left.length > 0 && {
        headerLeftBarButtonItems: header.left.map((item) => iosBarItem(item, env)),
      }),
    ...(header.right !== undefined &&
      header.right.length > 0 && {
        headerRightBarButtonItems: header.right.map((item) => iosBarItem(item, env)),
      }),
  };
}

/** Resolves the current platform, iOS version, and theme colors, then maps the description. */
export function useNativeHeaderConfig(
  header: PageHeader | undefined,
  hiddenTitle?: string,
): ScreenStackHeaderConfigProps {
  const platform = useMobilePlatform();
  const colors = useThemeColors();
  if (header === undefined) return hiddenHeaderConfig(hiddenTitle);
  return nativeHeaderConfig(header, {
    platform,
    liquidGlass: supportsLiquidGlass(Platform),
    colors,
  });
}

const styles = StyleSheet.create({
  items: { flexDirection: "row", alignItems: "center", gap: 4 },
  /** The bar of an iPad keeps 15 free at the left, the one of an iPhone 20. Rows stand at 20 on both. */
  first: { marginLeft: 5 },
  menuIcon: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  mark: { position: "absolute", top: 7, right: 6 },
  textButton: { minHeight: 48, justifyContent: "center", paddingHorizontal: 12 },
});
