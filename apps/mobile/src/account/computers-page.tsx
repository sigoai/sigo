// Phone Computers tab (board IOSSpaces, decisions 0126 and 0177): a pinned native bar with a large title, one action,
// `+` for another computer, and the system search field that collapses with the title. Typing shows the matching
// Spaces, terminals and computers in place of the list; cancelling restores it. Settings is on the Inbox tab.
//
// The screens inside scroll in `ComputersScrollView` (`computers-scroll.tsx`), which picks up this page's scroll props
// so the system insets drive large-title collapse and the Android top app bar elevates once scrolled.
import type { TerminalReference } from "@sigo/terminals/contract";
import type { ReactNode } from "react";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { backItem, type BackAction, type PageHeader } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { JumpSearchLayout, useJumpSearch } from "../split/jump-search.tsx";
import type { TerminalPlace } from "../terminal-link.ts";
import { HomeTabBottomInsetContext } from "../ui/patterns/home-tab-bar/homeTabContext.ts";
import type { OpenedSpaceTarget } from "./computer-tree-section.tsx";
import type { IndexedSpace } from "./computers-home.tsx";
import { ComputersScrollContext } from "./computers-scroll.tsx";

export function ComputersPage({
  inboxes,
  indexedSpaces,
  onAddComputer,
  onOpenSpace,
  onOpenTerminal,
  onOpenComputer,
  back,
  children,
}: {
  readonly inboxes: readonly ComputerInbox[];
  readonly indexedSpaces?: readonly IndexedSpace[] | undefined;
  /** Shows how to add a computer; left out where the page already does. */
  readonly onAddComputer: (() => void) | undefined;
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
    title: "Computers",
    titleMode: "large",
    ...(back !== undefined && { left: [backItem(back, "computers-back")] }),
    ...(onAddComputer && {
      right: [
        {
          kind: "button",
          icon: "add",
          accessibilityLabel: "Add computer",
          onPress: onAddComputer,
          testID: "computers-add",
        },
      ],
    }),
    search: jump.search,
    scrolled,
  };
  return (
    <PageStack header={header}>
      {/* The system insets already include the tab bar, so FormScrollView adds no extra tab spacer. */}
      <HomeTabBottomInsetContext value={0}>
        <ComputersScrollContext value={scrollProps}>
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
        </ComputersScrollContext>
      </HomeTabBottomInsetContext>
    </PageStack>
  );
}
