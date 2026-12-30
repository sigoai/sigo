// Mobile navigation actions: open details from home, Spaces, Bots, and deep links.
import type { TerminalReference } from "@sigo/terminals/contract";
import type { Dispatch, SetStateAction } from "react";

import type { SpacePageTarget } from "./account/space-target.ts";
import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import {
  leaveGoneBotConversation,
  moveBotToConversation,
  nameBotConversation,
  openBotConversation,
  openBotConversations,
} from "./mobile-navigation-bots.ts";
import {
  dismissMobileDetail,
  openBotFromHome,
  openSpaceFromHome,
  openTerminalChanges,
  openTerminalDiff,
  openTerminalFromBot,
  openTerminalFromHome,
  openTerminalFromSpace,
  popMobileNavigation,
  resetMobileNavigationToTab,
  switchTerminalPane,
  topMobileDetail,
  type MobileNavigationState,
} from "./mobile-navigation.ts";
import { terminalLink, type TerminalLink, type TerminalPlace } from "./terminal-link.ts";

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

  function selectBotFromHome(ref: SelectedBotRef) {
    setNav((current) => openBotFromHome(current, { ref }));
    dismissOverlays();
  }

  /** The ways between the pages of one Bot, from the page with this key. */
  const botPages = {
    openList: () => setNav(openBotConversations),
    open: (ref: SelectedBotRef, conversation: string) =>
      setNav((current) => openBotConversation(current, { ref, conversation })),
    opened: (key: string, conversation: string) =>
      setNav((current) => nameBotConversation(current, key, conversation)),
    moveTo: (key: string, conversation: string) =>
      setNav((current) => moveBotToConversation(current, key, conversation)),
    gone: (key: string) => setNav((current) => leaveGoneBotConversation(current, key)),
    leave: dismissDetail,
  };

  function selectSpaceFromHome(target: SpacePageTarget) {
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
    botPages,
    selectSpaceFromHome,
    selectTerminalFromSpace,
    popDetail,
    dismissDetail,
    goToInbox,
    goToSpaces,
    terminalDetails: {
      openChanges: (title: string, path?: string) =>
        setNav((current) => {
          const changes = openTerminalChanges(current, title);
          return changes !== current && path !== undefined
            ? openTerminalDiff(changes, path)
            : changes;
        }),
      openDiff: (path: string) => setNav((current) => openTerminalDiff(current, path)),
      selectPane: (reference: TerminalReference, title: string, place?: TerminalPlace) => {
        setNav((current) => {
          const terminal = topMobileDetail(current);
          if (terminal?.kind !== "terminal") return current;
          const link = terminalLink(terminal.link.service, reference.environmentId, reference);
          return switchTerminalPane(current, { link, title, place });
        });
      },
    },
  };
}
