// Page Header description (SIGO-658, design decision 0126): a declarative, platform-neutral description of a
// page's native navigation bar. Pages build one and hand it to a stack host (`PageStack` for tab roots,
// `MobileScreenStack` entries for pushed details); the host maps it to react-native-screens
// `ScreenStackHeaderConfig` (`native-header-config.tsx`). Pages never render an in-content JS header bar.
//
// Platform mapping summary:
// - iOS: items become native `UIBarButtonItem`s (`headerLeft/RightBarButtonItems`), menus become `UIMenu`
//   with checkmarks; iOS 26+ uses a transparent bar so Liquid Glass and the `automatic` scroll edge effect
//   show through; iOS < 26 uses the system opaque bar.
// - Android: the same items render as JS buttons / ChoiceSheet menus inside the Material 3 top app bar
//   (`ScreenStackHeaderLeft/RightView`), and `scrolled` switches the bar to its elevated state.
import type { ReactNode } from "react";
import type { ImageSourcePropType } from "react-native";

import menu from "../../assets/menu.png";
import type { IconName } from "../ui/foundation/iconName.ts";

interface PageHeaderItemBase {
  /** Screen-reader label; also the device-automation anchor for native iOS bar items (which have no testID). */
  readonly accessibilityLabel: string;
  /** Text label (e.g. `Done`, or the current computer name on the Inbox filter pill). */
  readonly title?: string;
  /** Glyph; iOS maps it to an SF Symbol via `ICON_SF_SYMBOLS`, Android renders the Ionicons glyph. */
  readonly icon?: IconName;
  /** Test anchor for the Android JS fallback; iOS native bar items cannot carry testIDs. */
  readonly testID?: string;
  readonly disabled?: boolean;
  /** iOS 26+: false leaves out the glass behind the button, for a bar that is one line of text (PhoneTerminals). */
  readonly glass?: boolean;
}

/** Bar button that runs an action. */
export interface PageHeaderButton extends PageHeaderItemBase {
  readonly kind: "button";
  readonly onPress: () => void;
  /** `done` renders the bold confirm style (e.g. Settings sheet `Done`). Defaults to `plain`. */
  readonly variant?: "plain" | "done";
  /**
   * The dot of Done at the corner of the glyph: something behind the button was finished and not looked at. The label
   * says it in words too. iOS draws it as the system badge, which begins with iOS 26.
   */
  readonly mark?: "done";
  /** iOS: a drawing of our own in the place of `icon`, where the system has no such symbol. */
  readonly image?: ImageSourcePropType;
  /** iOS 26+: a red dot at its edge, when something behind the button needs the person. */
  readonly waits?: boolean;
}

/** One row of a header menu. */
export interface PageHeaderMenuAction {
  readonly title: string;
  readonly subtitle?: string;
  readonly icon?: IconName;
  readonly disabled?: boolean;
  readonly onPress: () => void;
  /** Checked state for selection menus; omit for plain command rows. */
  readonly checked?: boolean;
  readonly destructive?: boolean;
  readonly testID?: string;
}

/** Bar button that opens a native menu (iOS `UIMenu`; Android ChoiceSheet fallback). */
export interface PageHeaderMenu extends PageHeaderItemBase {
  readonly kind: "menu";
  /** Menu title shown above the rows (e.g. `Filter by computer`). */
  readonly menuTitle?: string;
  readonly actions: readonly PageHeaderMenuAction[];
  /** An inline, single-selection group before the command rows. */
  readonly leadingSelection?: readonly PageHeaderMenuAction[];
  /** An inline group below the main command rows. */
  readonly trailingActions?: readonly PageHeaderMenuAction[];
  /** Informational row below the commands. */
  readonly footer?: { readonly title: string; readonly subtitle?: string };
}

export type PageHeaderItem = PageHeaderButton | PageHeaderMenu;

/** System navigation bar search field (iOS `UISearchController`; Android toolbar search action). */
export interface PageHeaderSearch {
  readonly placeholder: string;
  readonly onChangeText: (text: string) => void;
  /** iOS Cancel button / Android search close: the page should clear its query and restore the list. */
  readonly onCancel?: () => void;
  /** iOS: collapse the field together with the large title while scrolling. Defaults to true. */
  readonly hideWhenScrolling?: boolean;
  /** iOS: the page of the search tab. The system draws the field in the tab bar, over the keyboard. */
  readonly inTabBar?: boolean;
}

export interface PageHeader {
  /** Bar title; also the automatic back title of the next pushed page. */
  readonly title: string;
  /**
   * `large` for root tab pages: iOS large title that collapses into the inline bar title while scrolling.
   * `standard` (default) for pushed details. Android always uses the M3 small top app bar.
   */
  readonly titleMode?: "large" | "standard";
  /** Leading items (after the system back button on pushed pages). */
  readonly left?: readonly PageHeaderItem[];
  /** iOS: the page's own view in the place of `left`, without glass (PhoneTerminals: what the list shows). */
  readonly leadingView?: ReactNode;
  /** Stands before everything else at the left. Only the shell of a wide screen sets it, where a page has no Back. */
  readonly lead?: ReactNode;
  /** Trailing items, in visual order from the leading edge. */
  readonly right?: readonly PageHeaderItem[];
  /** Overrides the system back title; defaults to the previous page's title. */
  readonly backTitle?: string;
  /** iOS: show only the system back chevron when false. */
  readonly backTitleVisible?: boolean;
  readonly hideBackButton?: boolean;
  /** Custom title view replacing the text title (title + subtitle, progress dots, Bot name capsule). */
  readonly titleView?: ReactNode;
  readonly search?: PageHeaderSearch;
  /**
   * True (default): content scrolls under the bar and the page's main ScrollView must set
   * `contentInsetAdjustmentBehavior="automatic"`. False: content is laid out below the bar
   * (measured layouts such as the terminal viewport that must not resize under the bar).
   */
  readonly contentBehindBar?: boolean;
  /** The bar lies on the ground of the page: `grouped` is the gray one, `terminal` that of a terminal. Defaults to the canvas. */
  readonly ground?: "grouped" | "terminal";
  /**
   * Temporarily hides the bar while keeping `title` as the next page's back title (e.g. Terminal in landscape with
   * the keyboard up). Only toggle it on pushed pages: in modal stacks a visibility change remounts the content.
   */
  readonly hidden?: boolean;
  /** Android: content is scrolled past the top, so the top app bar shows its elevated state. See `usePageScrolled`. */
  readonly scrolled?: boolean;
}

/** Back to a named source page: the title shown next to the chevron and the action that goes there. */
export interface BackAction {
  readonly title: string;
  readonly onPress: () => void;
}

/**
 * Leading back item for pages the system back button cannot serve: a modal hosting a single-item `PageStack` (Queue,
 * Bot decision; orchestrator decision 2) has no previous page, and in-tab back (Spaces to the computer list) stays inside
 * one stack item. Shows a chevron plus the source title and keeps the board's screen-reader label `Back to <source>`.
 */
export function backItem(back: BackAction, testID?: string): PageHeaderButton {
  return {
    kind: "button",
    icon: "chevron-back",
    title: back.title,
    accessibilityLabel: `Back to ${back.title}`,
    onPress: back.onPress,
    ...(testID !== undefined && { testID }),
  };
}

/** The button at the top left of the first pages of the phone. It opens the side menu (board IOSSpaces). */
export function menuHeaderItem(
  onPress: () => void,
  testID: string,
  waits = false,
): PageHeaderButton {
  return {
    kind: "button",
    icon: "menu",
    image: menu,
    accessibilityLabel: waits ? "Menu, something needs you in another Space" : "Menu",
    onPress,
    testID,
    waits,
  };
}
