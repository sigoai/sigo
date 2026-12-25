// Phone Spaces tab (board IOSSpaces, decisions 0126 and 0202): a pinned native bar with a large title, a filter by
// computer, `+` for a Space or another computer, and the system search field that collapses with the title. Typing shows the matching
// Spaces, terminals and computers in place of the list; cancelling restores it. Settings is on the Inbox tab.
//
// The screens inside scroll in `SpacesScrollView` (`spaces-scroll.tsx`), which picks up this page's scroll props
// so the system insets drive large-title collapse and the Android top app bar elevates once scrolled.
import type { TerminalReference } from "@sigo/terminals/contract";
import type { ReactNode } from "react";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import {
  backItem,
  type BackAction,
  type PageHeader,
  type PageHeaderItem,
} from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { JumpSearchLayout, useJumpSearch } from "../split/jump-search.tsx";
import type { TerminalPlace } from "../terminal-link.ts";
import { HomeTabBottomInsetContext } from "../ui/patterns/home-tab-bar/homeTabContext.ts";
import type { OpenedSpaceTarget } from "./space-target.ts";
import type { IndexedSpace } from "./spaces-home.tsx";
import { SpacesScrollContext } from "./spaces-scroll.tsx";

export function SpacesPage({
  inboxes,
  indexedSpaces,
  actions,
  onOpenSpace,
  onOpenTerminal,
  onOpenComputer,
  back,
  children,
}: {
  readonly inboxes: readonly ComputerInbox[];
  readonly indexedSpaces?: readonly IndexedSpace[] | undefined;
  /** The filter and `+`; none while the page is a step of its own, such as confirming a device. */
  readonly actions: readonly PageHeaderItem[];
  readonly onOpenSpace?: ((target: OpenedSpaceTarget) => void) | undefined;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onOpenComputer: (computer: { id: string; name: string }) => void;
  /** Optional leading back item (e.g. from device confirmation). */
  readonly back?: BackAction | undefined;
  readonly children: ReactNode;
}) {
  const jump = useJumpSearch("Search");
  const { scrolled, scrollProps } = usePageScrolled();
  const header: PageHeader = {
    title: "Spaces",
    titleMode: "large",
    ...(back !== undefined && { left: [backItem(back, "spaces-back")] }),
    right: actions,
    search: jump.search,
    scrolled,
  };
  return (
    <PageStack header={header}>
      {/* The system insets already include the tab bar, so FormScrollView adds no extra tab spacer. */}
      <HomeTabBottomInsetContext value={0}>
        <SpacesScrollContext value={scrollProps}>
          <JumpSearchLayout
            jump={jump}
            inboxes={inboxes}
            spaces={indexedSpaces}
            scrollProps={scrollProps}
            onOpenSpace={onOpenSpace}
            onOpenTerminal={onOpenTerminal}
            onOpenComputer={onOpenComputer}
          >
            {children}
          </JumpSearchLayout>
        </SpacesScrollContext>
      </HomeTabBottomInsetContext>
    </PageStack>
  );
}
