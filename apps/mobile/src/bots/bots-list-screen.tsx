// The Bots tab of the phone (IOSBotsList board, decision 0234): one line of text as its bar and the list under it.
import { useStore } from "@sigo/state/react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { menuHeaderItem, type PageHeaderButton } from "../page-header/page-header.ts";
import { PageScroll } from "../page-header/page-scroll.tsx";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { TitleSwitcher } from "../ui/index.ts";
import { botDeletionsStore } from "./bot-deletions.ts";
import { BotsList, BotsNotice, type BotsListProps } from "./bots-list.tsx";

export type { SelectedBotRef } from "./bots-list.tsx";

export function BotsListScreen({
  onSearch,
  onMenu,
  ...list
}: BotsListProps & {
  /** Android has Search in the bar; iOS has it beside the tabs. */
  readonly onSearch?: (() => void) | undefined;
  /** Opens the side menu. A wide screen has none. */
  readonly onMenu?: (() => void) | undefined;
}) {
  const android = useMobilePlatform() === "android";
  const { bottom } = useSafeAreaInsets();
  const { deleting, notice } = useStore(botDeletionsStore, (state) => state);
  const { scrolled, scrollProps } = usePageScrolled();
  // The empty page has its own button for the first Bot.
  const canAdd = list.entries.length > 0 || list.status !== "ready";
  const right: PageHeaderButton[] = [
    ...(android && onSearch
      ? [
          {
            kind: "button",
            icon: "search",
            accessibilityLabel: "Search",
            testID: "bots-search-button",
            onPress: onSearch,
          } as const,
        ]
      : []),
    ...(canAdd
      ? [
          {
            kind: "button",
            icon: "add",
            accessibilityLabel: "New Bot",
            testID: "bots-new-button",
            onPress: list.onNewBot,
          } as const,
        ]
      : []),
  ];
  return (
    <PageStack
      header={{
        title: android ? "Bots" : "",
        ...(onMenu && { left: [menuHeaderItem(onMenu, "bots-menu")] }),
        leadingView: (
          <TitleSwitcher title="Bots" chevron={false} onPress={onMenu} testID="bots-title" />
        ),
        right,
        scrolled,
      }}
    >
      {/* The list comes first: the native bar follows the first scroll view. */}
      <PageScroll testID="bots-list-screen" {...scrollProps} className="flex-1 bg-surface-canvas">
        <BotsList {...list} deleting={deleting} />
      </PageScroll>
      {notice !== undefined && <BotsNotice text={notice} bottom={bottom + 8} />}
    </PageStack>
  );
}
