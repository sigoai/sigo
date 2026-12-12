// Phone Spaces tab page (SIGO-660, design decision 0126, board IOSSpaces): hosts the Spaces screens under a pinned
// native navigation bar with a large `Spaces` title, a trailing Settings gear, and the system navigation bar search
// field that collapses with the title. Typing searches terminals and computers like the iPad sidebar
// ("Jump to terminal or Space") and shows the results in place of the list; cancelling restores the list.
//
// The Spaces screens (`ComputersScreen`, `ComputerScreen` states, `SpaceList`, `SpaceDetail`, `DeviceConfirmScreen`)
// scroll in `SpacesScrollView` (`spaces-scroll.tsx`), which picks up this page's scroll props so the system insets
// drive large-title collapse and the Android top app bar elevates once scrolled.
import type { TerminalReference } from "@sigo/terminals/contract";
import type { ReactNode } from "react";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import {
  backItem,
  settingsHeaderItem,
  type BackAction,
  type PageHeader,
} from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { JumpSearchLayout, useJumpSearch } from "../split/jump-search.tsx";
import type { TerminalPlace } from "../terminal-link.ts";
import { HomeTabBottomInsetContext } from "../ui/patterns/home-tab-bar/homeTabContext.ts";
import type { OpenedSpaceTarget } from "./space-list.tsx";
import type { IndexedSpace } from "./spaces-home.tsx";
import { SpacesScrollContext } from "./spaces-scroll.tsx";

export function SpacesPage({
  inboxes,
  indexedSpaces,
  onSettings,
  onOpenSpace,
  onOpenTerminal,
  onOpenComputer,
  back,
  children,
}: {
  readonly inboxes: readonly ComputerInbox[];
  readonly indexedSpaces?: readonly IndexedSpace[] | undefined;
  readonly onSettings: () => void;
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
    right: [settingsHeaderItem(onSettings, "spaces-settings")],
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
