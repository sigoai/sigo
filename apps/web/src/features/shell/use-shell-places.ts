import { useNavigate } from "@tanstack/react-router";

import type { ComputerInboxes } from "../inbox/account-inbox.ts";
import { waitingThings } from "../inbox/waiting.ts";
import { useAccountWorkspaceInbox } from "../workspaces/workspace-inbox-items.tsx";
import { useRefusedComputers } from "./computer-in-front.ts";
import { placeOf, type PageInFront } from "./navigation/page-in-front.ts";
import type { PlacePages } from "./navigation/place-pages.ts";
import { placeLinks } from "./navigation/use-place-pages.ts";
import type { SidebarDrawer } from "./sidebar-drawer.tsx";
import type { AccountBotList } from "./sidebar/bots-list.tsx";
import { useBotsHome } from "./use-bots-home.ts";
import { useNextWaiting } from "./use-next-waiting.ts";
import type { ShellDirectory } from "./use-shell-computers.ts";

/** What waits in the three places, and where the icon of each leads (decision 0227). */
export function useShellPlaces({
  href,
  inFront,
  pages,
  directory,
  inbox,
  bots,
  drawer,
  openCard,
  openApproval,
}: {
  /** The address of the page. */
  readonly href: string;
  readonly inFront: PageInFront;
  /** Where each place was left. */
  readonly pages: PlacePages;
  readonly directory: ShellDirectory;
  readonly inbox: ComputerInboxes;
  readonly bots: AccountBotList;
  readonly drawer: Pick<SidebarDrawer, "layout" | "show">;
} & Pick<Parameters<typeof useNextWaiting>[1], "openCard" | "openApproval">) {
  const navigate = useNavigate();
  const { items: requests, mentions = [] } = useAccountWorkspaceInbox(true);
  const { view, devices, now } = inbox;
  const waiting = waitingThings(
    {
      agents: view.waiting,
      approvals: view.approvals,
      devices,
      asks: bots.asks,
      requests,
      mentions,
    },
    now,
  );
  const { computers, trusted } = directory;
  const botsHome = useBotsHome({
    computers,
    computersFailed: directory.failed,
    trusted,
    refused: useRefusedComputers(),
    inboxes: inbox.inboxes,
    waiting,
    pages,
    bots,
  });
  const links = placeLinks(pages, botsHome.home, trusted.ids);
  const inWorkspaces = placeOf(inFront) === "workspaces";
  useNextWaiting(waiting, {
    href,
    terminal:
      inFront.kind === "computer" && inFront.terminal
        ? { environmentId: inFront.environmentId, ...inFront.terminal }
        : undefined,
    mark: inbox.mark,
    openCard,
    openApproval,
    requests: {
      shown: inWorkspaces && drawer.layout.sidebar !== "folded",
      inFront: inWorkspaces,
      open: () => void navigate(links.workspaces),
      unfold: drawer.show,
    },
  });
  return { waiting, botsHome, links };
}
