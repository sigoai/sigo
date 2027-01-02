// Mobile navigation actions: open details from the tabs, Bots, and deep links.
import type { BotPlace } from "@sigo/bots/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import type { Dispatch, SetStateAction } from "react";

import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import {
  leaveGoneBotConversation,
  moveBotToConversation,
  nameBotConversation,
  openBotConversation,
  openBotConversations,
  openBotPlace,
  showLocalTask,
} from "./mobile-navigation-bots.ts";
import {
  dismissMobileDetail,
  openBotFromBot,
  openBotFromHome,
  openChangesFromHome,
  openTerminalChanges,
  openTerminalFromBot,
  openTerminalFromHome,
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
}: {
  readonly setNav: Dispatch<SetStateAction<MobileNavigationState>>;
  readonly dismissOverlays: () => void;
}) {
  function selectTerminalFromHome(next: TerminalLink, title?: string, place?: TerminalPlace) {
    setNav((current) => openTerminalFromHome(current, { link: next, title, place }));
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
    goTo: (ref: SelectedBotRef, place: BotPlace) =>
      setNav((current) => openBotPlace(current, { ref, place })),
    gone: (key: string) => setNav((current) => leaveGoneBotConversation(current, key)),
    showTask: (key: string, taskId: string) =>
      setNav((current) => showLocalTask(current, key, taskId)),
    leave: dismissDetail,
  };

  function selectChangesFromHome(link: TerminalLink, title: string) {
    setNav((current) => openChangesFromHome(current, link, title));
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
  }

  return {
    selectTerminalFromHome,
    selectTerminalFromBot,
    selectBotFromHome,
    selectBotFromBot: (ref: SelectedBotRef) => {
      setNav((current) => openBotFromBot(current, { ref }));
      dismissOverlays();
    },
    botPages,
    selectChangesFromHome,
    popDetail,
    dismissDetail,
    goToInbox,
    terminalDetails: {
      openChanges: (title: string, path?: string) =>
        setNav((current) => openTerminalChanges(current, title, path)),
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
