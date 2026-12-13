// Mobile navigation actions: open details from home, Spaces, Bots, and deep links.
import type { Dispatch, SetStateAction } from "react";

import type { OpenedSpaceTarget } from "./account/space-list.tsx";
import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import {
  dismissMobileDetail,
  openBotFromHome,
  openSpaceFromHome,
  openTerminalFromBot,
  openTerminalFromHome,
  openTerminalFromSpace,
  popMobileNavigation,
  resetMobileNavigationToTab,
  type MobileNavigationState,
} from "./mobile-navigation.ts";
import type { TerminalLink, TerminalPlace } from "./terminal-link.ts";

export function useMobileNavigationActions({
  setNav,
  dismissOverlays,
  clearInlineReply,
}: {
  readonly setNav: Dispatch<SetStateAction<MobileNavigationState>>;
  readonly dismissOverlays: () => void;
  readonly clearInlineReply: () => void;
}) {
  function selectTerminalFromHome(
    next: TerminalLink,
    viaInbox = false,
    title?: string,
    place?: TerminalPlace,
  ) {
    setNav((current) =>
      openTerminalFromHome(current, {
        link: next,
        fromInbox: viaInbox,
        originTab: viaInbox ? "inbox" : "spaces",
        title,
        place,
      }),
    );
    dismissOverlays();
  }

  function selectTerminalFromBot(next: TerminalLink, title?: string, place?: TerminalPlace) {
    setNav((current) => openTerminalFromBot(current, { link: next, title, place }));
    dismissOverlays();
  }

  function selectBotFromHome(ref: SelectedBotRef, environmentName: string, online: boolean) {
    setNav((current) => openBotFromHome(current, { ref, environmentName, online }));
    dismissOverlays();
  }

  function selectSpaceFromHome(target: OpenedSpaceTarget) {
    setNav((current) => openSpaceFromHome(current, target));
    dismissOverlays();
  }

  function selectTerminalFromSpace(next: TerminalLink, title?: string, place?: TerminalPlace) {
    setNav((current) => openTerminalFromSpace(current, { link: next, title, place }));
    dismissOverlays();
  }

  function popDetail() {
    setNav(popMobileNavigation);
  }

  function dismissDetail(key: string) {
    setNav((current) => dismissMobileDetail(current, key));
  }

  function goToInbox() {
    setNav((current) => resetMobileNavigationToTab(current, "inbox"));
    clearInlineReply();
  }

  function goToSpaces() {
    setNav((current) => resetMobileNavigationToTab(current, "spaces"));
    clearInlineReply();
  }

  return {
    selectTerminalFromHome,
    selectTerminalFromBot,
    selectBotFromHome,
    selectSpaceFromHome,
    selectTerminalFromSpace,
    popDetail,
    dismissDetail,
    goToInbox,
    goToSpaces,
  };
}
