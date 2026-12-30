// The places of the phone (board PhoneTabs, decision 0234) with their tabs: the bar of the system, or the foot of the
// list's column on a wide screen (decision 0235).
import type { ReactNode } from "react";
import { Platform } from "react-native";

import botsFilled from "../assets/tab-bots-filled.png";
import bots from "../assets/tab-bots.png";
import tasksFilled from "../assets/tab-tasks-filled.png";
import tasks from "../assets/tab-tasks.png";
import terminalsFilled from "../assets/tab-terminals-filled.png";
import terminals from "../assets/tab-terminals.png";
import { ScreenModal } from "./page-header/screen-modal.tsx";
import { SearchPage, SearchView, type SearchPageProps } from "./search/search-page.tsx";
import { ColumnHome, type ColumnTab, type ColumnTabKey } from "./split/column-home.tsx";
import { HomeTabBar, type HomeTabKey, type TabBarItem } from "./ui/index.ts";

// Drawn from the paths of the board at 27 pt: thin lines, and filled when chosen.
const IMAGES = {
  inbox: { default: terminals, selected: terminalsFilled },
  bots: { default: bots, selected: botsFilled },
  tasks: { default: tasks, selected: tasksFilled },
} as const;

const SEARCH: TabBarItem<HomeTabKey> = {
  key: "search",
  label: "Search",
  icon: { sf: "magnifyingglass" },
  role: "search",
};

export interface HomeTabsShellProps {
  readonly split: boolean;
  readonly tab: HomeTabKey;
  readonly onTab: (tab: HomeTabKey) => void;
  /** How many agents and how many Bots wait for the person. */
  readonly counts: { readonly inbox: number; readonly bots: number };
  readonly pages: Readonly<Record<ColumnTabKey, ReactNode>>;
  readonly search: SearchPageProps;
  /** Android: Search lies over the whole screen. */
  readonly searchOpen: boolean;
  readonly onCloseSearch: () => void;
}

export function HomeTabsShell({
  split,
  tab,
  onTab,
  counts,
  pages,
  search,
  searchOpen,
  onCloseSearch,
}: HomeTabsShellProps) {
  const android = Platform.OS === "android";
  const tabs: readonly ColumnTab[] = [
    { key: "inbox", label: "Terminals", image: IMAGES.inbox, count: counts.inbox },
    { key: "bots", label: "Bots", image: IMAGES.bots, count: counts.bots },
    { key: "tasks", label: "Tasks", image: IMAGES.tasks, count: 0 },
  ];
  if (split)
    return <ColumnHome tabs={tabs} tab={tab} onTab={onTab} pages={pages} search={search} />;
  return (
    <>
      <HomeTabBar
        items={[
          ...tabs.map(({ key, label, image, count }): TabBarItem<HomeTabKey> => ({
            key,
            label,
            icon: { src: image, renderingMode: "template" },
            badge: count,
            badgeLabel: `${count} need you`,
          })),
          ...(android ? [] : [SEARCH]),
        ]}
        selected={tab}
        onSelect={onTab}
        pages={{ ...pages, search: android ? null : <SearchPage {...search} /> }}
      />
      {android && searchOpen && (
        <ScreenModal screenId="search" presentation="fullScreenModal" onDismiss={onCloseSearch}>
          <SearchView {...search} onClose={onCloseSearch} />
        </ScreenModal>
      )}
    </>
  );
}
