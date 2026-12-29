import type { Scope } from "@sigo/commands";
import { FIRST_BOT } from "@sigo/commands/page-routes";
import { isRelayId } from "@sigo/relay/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useLocation,
  useMatches,
  useNavigate,
  useParams,
  useRouteContext,
  useSearch,
} from "@tanstack/react-router";
import { useEffect, useEffectEvent, useMemo, useState, type ReactNode } from "react";

import { accountEnvironmentsQuery } from "../account/account-session.ts";
import { BrowserAccountServiceContext } from "../account/account-transport.ts";
import { FIRST_BOT_ROUTE } from "../bots/bot-links.ts";
import { shownComputers } from "../computers/workbench-computers.ts";
import {
  EnvironmentContext,
  environmentSessionForRoute,
  type EnvironmentSession,
} from "../environment/environment-context.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";
import { readFocusedPane, readPeekedTerminal } from "../environment/terminal-place.ts";
import { useTrustedComputers } from "../environment/trusted-computers.ts";
import { useCreateAccountInbox } from "../inbox/account-inbox.ts";
import { useApprovalCard } from "../inbox/approval-card.tsx";
import { placeCounts, waitingThings } from "../inbox/waiting.ts";
import { ShellInbox } from "../lending/lending-host.tsx";
import { PeekProvider } from "../peek/peek-slot.tsx";
import { useWebAccessState } from "../security/access-scopes.ts";
import { SettingsDialog } from "../settings/settings-dialog.tsx";
import { useAccountWorkspaceInbox } from "../workspaces/workspace-inbox-items.tsx";
import {
  BrowserCommandPalette,
  BrowserPaletteContext,
  type BrowserPaletteController,
} from "./browser-command-palette.tsx";
import { BrowserRightRailChrome, useBrowserRightRail } from "./browser-right-rail.tsx";
import { CloseNotice } from "./close-notice.tsx";
import { useRefusedComputers } from "./computer-in-front.ts";
import { useLastFailure } from "./last-failure.ts";
import { lastLocationOf, recordLastLocation } from "./last-location.ts";
import { ListFoldedContext } from "./list-folded.ts";
import { Navigation } from "./navigation/navigation.tsx";
import { pageInFront, placeOf, type PageInFront } from "./navigation/page-in-front.ts";
import { placePageOf, type PlacePages } from "./navigation/place-pages.ts";
import { placeLinks, usePlacePages } from "./navigation/use-place-pages.ts";
import { placesInFront, useRecordedVisits } from "./palette-visits.ts";
import { markWorkbenchShown } from "./restore-location.ts";
import { FilesRailContext, RightRailHostContext } from "./right-rail-context.ts";
import { SidebarToggle, useSidebarDrawer } from "./sidebar-drawer.tsx";
import { SearchButton, ShellLists } from "./sidebar/shell-lists.tsx";
import { BotsHomeContext, useBotsHome } from "./use-bots-home.ts";
import { useBotsOfAccount } from "./use-bots-of-account.tsx";
import { useNextWaiting } from "./use-next-waiting.ts";
import { useShellLocalTasks } from "./use-shell-local-tasks.tsx";

const FIRST_COMPUTER_MS = 5_000;

// The browser workbench (ADR-0098): one frame around every page after sign-in. It stays mounted
// while the page changes. Desktop hosts the same pages without it.

function useShellAddress() {
  const search = useSearch({ strict: false });
  const params = useParams({ strict: false });
  const environmentId =
    params.environmentId && isRelayId(params.environmentId) ? params.environmentId : undefined;
  return { search, params, environmentId };
}

function usePageInFront(): PageInFront {
  const { search, params, environmentId } = useShellAddress();
  const focusedTerminal = useLocation({
    select: ({ state }) => readPeekedTerminal(state) ?? readFocusedPane(state)?.terminalId,
  });
  // Of the same matches as the params: `useMatchRoute` follows a step later, and the first Bot would be its computer.
  const route = useMatches({ select: (matches) => matches.at(-1)?.fullPath.replace(/\/$/, "") });
  let list: "bots" | "computers" | undefined;
  if (route === FIRST_BOT_ROUTE) list = "bots";
  else if (route === "/computers") list = "computers";
  return pageInFront({ params: { ...params, environmentId }, search, list, focusedTerminal });
}

export function WebShell({
  service,
  accountId,
  children,
}: {
  service: URL;
  accountId: string;
  children: ReactNode;
}) {
  const { environmentId } = useShellAddress();
  const context = useRouteContext({ from: "__root__" });
  const session = useWebAccessState(() =>
    environmentId ? environmentSessionForRoute(context, service, environmentId) : undefined,
  );
  return (
    <BrowserAccountServiceContext value={service}>
      <EnvironmentContext value={session}>
        <PeekProvider key={JSON.stringify([service.origin, accountId])}>
          <ShellFrame service={service} accountId={accountId} session={session}>
            {children}
          </ShellFrame>
        </PeekProvider>
      </EnvironmentContext>
    </BrowserAccountServiceContext>
  );
}

/**
 * Remembers the page for the next visit, once a computer that it names has answered or was known, and gives the pages
 * that the Places were left on. Home is not a page to return to: it leads on to a Bot.
 */
function useRecordedLocation(
  service: URL,
  accountId: string,
  /** Whether the computer in front has answered this browser. */
  known: boolean,
  inFront: PageInFront,
): PlacePages {
  const { params, search, environmentId } = useShellAddress();
  const queryClient = useQueryClient();
  const list = inFront.kind === "computers";
  const first = inFront.kind === "computer" && inFront.bot === FIRST_BOT;
  const location = list
    ? ({ kind: "computers" } as const)
    : first
      ? undefined
      : lastLocationOf(environmentId ? params : {}, search);
  const unknown =
    location === undefined
      ? params.environmentId !== undefined && !(first && known)
      : "environmentId" in location && !known;
  const recorded = unknown ? "wait" : location;
  const record = useEffectEvent(() => {
    if (recorded !== "wait") recordLastLocation({ origin: service.origin, accountId }, recorded);
  });
  /** The location is a new object on every render; this changes only with what it names. */
  const identity = JSON.stringify([service.origin, accountId, recorded]);
  useEffect(() => {
    markWorkbenchShown(queryClient);
    record();
  }, [identity, queryClient]);
  const page = unknown || first ? undefined : placePageOf(environmentId ? params : {}, search);
  return usePlacePages({ origin: service.origin, accountId }, page);
}

/** Computers opened since this page was loaded, the one in front included. */
function useVisitedComputers(inFront: PageInFront): readonly string[] {
  const [visited, setVisited] = useState<readonly string[]>([]);
  const current = inFront.kind === "computer" ? inFront.environmentId : undefined;
  if (!current || visited.includes(current)) return visited;
  const next = [...visited, current];
  setVisited(next);
  return next;
}

function ShellFrame({
  service,
  accountId,
  session,
  children,
}: {
  service: URL;
  accountId: string;
  session: EnvironmentSession | undefined;
  children: ReactNode;
}) {
  const { environmentId } = useShellAddress();
  const href = useLocation({ select: (location) => location.href });
  const inFront = usePageInFront();
  const place = placeOf(inFront);
  const visited = useVisitedComputers(inFront);
  const opened =
    session && environmentId && visited.includes(environmentId) ? environmentId : undefined;
  const list = useQuery({
    ...accountEnvironmentsQuery(service),
    // The page says that the first computer shows up by itself.
    refetchInterval: ({ state }) =>
      state.data?.environments.length === 0 ? FIRST_COMPUTER_MS : false,
  });
  const listFailed = useLastFailure(list) !== null;
  const listed = list.data?.environments;
  // One opened by its address stays listed: its page reads the Spaces that the sidebar keeps current.
  const computers = useMemo(() => {
    if (!listed) return undefined;
    const offered = new Set(shownComputers(listed));
    return listed.filter((item) => offered.has(item) || visited.includes(item.id));
  }, [listed, visited]);
  const known =
    useEnvironmentTopology(session?.client, false, session !== undefined).projection !== undefined;
  // One that this build does not offer may trust this browser from another build.
  const trust = useTrustedComputers(
    service,
    accountId,
    environmentId,
    known ? environmentId : undefined,
  );
  const trusted = trust.ids.filter(
    (id) => !listed?.some((item) => item.id === id) || computers?.some((item) => item.id === id),
  );
  const pages = useRecordedLocation(service, accountId, known, inFront);
  const inbox = useCreateAccountInbox({
    service,
    computers,
    trusted,
    answering: known ? environmentId : undefined,
  });

  const { toggleButtonRef, setHostElement, ...rail } = useBrowserRightRail(
    inFront.kind === "computer" && inFront.space !== undefined,
  );
  const { toggleRef: sidebarToggleRef, sidebarRef, pageRef, ...drawer } = useSidebarDrawer(href);
  const { sidebar } = drawer.layout;

  const places = placesInFront(inFront);
  useRecordedVisits(places[0], known);
  const { palette, setPalette, controller: paletteController } = usePaletteState();
  const connected = inbox.inboxes
    .filter((it) => it.connected && it.computer.online)
    .map(({ computer }) => computer.id);
  const bots = useBotsOfAccount(
    service,
    session,
    opened,
    connected,
    { computers, failed: listFailed, retry: () => void list.refetch() },
    trusted,
    inFront.kind === "computer" ? inFront.bot : undefined,
  );
  const onSearch = () => paletteController.open();
  const { items: workspaceItems, mentions = [] } = useAccountWorkspaceInbox(true);
  const localTasks = useShellLocalTasks(
    service,
    (id) => listed?.find((item) => item.id === id)?.name,
  );
  const approval = useApprovalCard();
  const navigate = useNavigate();
  const { view, devices, now } = inbox;
  const waiting = waitingThings(
    {
      agents: view.waiting,
      approvals: view.approvals,
      devices,
      asks: bots.list.asks,
      requests: workspaceItems,
      mentions,
    },
    now,
  );
  const botsHome = useBotsHome({
    computers,
    computersFailed: listFailed,
    trusted: { ids: trusted, known: trust.known },
    refused: useRefusedComputers(),
    inboxes: inbox.inboxes,
    waiting,
    pages,
    bots: bots.list,
  });
  const links = placeLinks(pages, botsHome.home, trusted);
  useNextWaiting(waiting, {
    href,
    terminal:
      inFront.kind === "computer" && inFront.terminal
        ? { environmentId: inFront.environmentId, ...inFront.terminal }
        : undefined,
    mark: inbox.mark,
    openCard: localTasks.openCard,
    openApproval: approval.open,
    requests: {
      shown: place === "workspaces" && sidebar !== "folded",
      inFront: place === "workspaces",
      open: () => void navigate(links.workspaces),
      unfold: drawer.show,
    },
  });

  return (
    <ShellInbox inbox={{ ...inbox, waiting }} onNewBot={bots.onNewBotOn}>
      <BrowserPaletteContext value={paletteController}>
        <RightRailHostContext value={rail.hostElement}>
          <FilesRailContext value={rail.controller}>
            <div
              className="workbench-shell"
              style={rail.shellStyle}
              data-sidebar={sidebar}
              data-one-pane={drawer.layout.onePane ? "true" : undefined}
              data-right-rail={rail.available ? (rail.open ? "open" : "closed") : undefined}
              data-right-rail-overlay={rail.overlay ? "true" : undefined}
            >
              <Navigation
                service={service}
                current={place}
                counts={placeCounts(waiting)}
                links={links}
              />
              <SidebarToggle
                ref={sidebarToggleRef}
                open={sidebar !== "folded"}
                onToggle={drawer.toggle}
              />
              <aside
                ref={sidebarRef}
                aria-label="Sidebar"
                className="workbench-sidebar"
                hidden={sidebar === "folded"}
                onClick={(event) => {
                  // The router prevents the default of a link that it follows in this page.
                  if (event.defaultPrevented) drawer.choose();
                }}
              >
                <ShellLists
                  computers={{
                    service,
                    computers,
                    onRetry: listFailed ? () => void list.refetch() : undefined,
                    visited,
                    trusted,
                  }}
                  bots={bots.list}
                  inFront={inFront}
                  onSearch={() => {
                    drawer.choose();
                    onSearch();
                  }}
                  onOpenTask={localTasks.openCard}
                  onOpenApproval={approval.open}
                />
              </aside>
              {sidebar === "over" && (
                <div
                  data-slot="sidebar-veil"
                  className="workbench-sidebar-veil"
                  onClick={drawer.close}
                />
              )}
              {sidebar !== "inline" && (
                <div data-slot="shell-strip" className="workbench-strip">
                  <SearchButton onSearch={onSearch} />
                </div>
              )}
              <div
                ref={pageRef}
                tabIndex={-1}
                className="window-scene-slot outline-none"
                inert={sidebar === "over"}
              >
                <ListFoldedContext value={sidebar !== "inline"}>
                  <BotsHomeContext value={botsHome}>{children}</BotsHomeContext>
                </ListFoldedContext>
              </div>
              {rail.available && (
                <BrowserRightRailChrome
                  open={rail.open}
                  overlay={rail.overlay}
                  hostRef={setHostElement}
                  toggleRef={toggleButtonRef}
                  onToggle={rail.toggle}
                  onClose={rail.closeWithFocusReturn}
                />
              )}
              <CloseNotice />
              <SettingsDialog />
              <BrowserCommandPalette
                service={service}
                computers={computers}
                readable={opened ? [opened, ...trusted] : trusted}
                current={places}
                returnFocus={palette.focus}
                onOpen={paletteController.open}
                open={palette.open}
                onOpenChange={(open) => setPalette((current) => ({ ...current, open }))}
                initialScope={palette.scope}
                bots={bots.list.bots}
                {...(bots.list.onNewBot && { onNewBot: bots.list.onNewBot })}
              />
              {bots.dialog}
              {localTasks.dialog}
              {approval.card}
            </div>
          </FilesRailContext>
        </RightRailHostContext>
      </BrowserPaletteContext>
    </ShellInbox>
  );
}

/** The palette, with what had the keyboard when it opened. */
function usePaletteState() {
  const [palette, setPalette] = useState<{
    open: boolean;
    scope?: Scope | undefined;
    focus: HTMLElement | null;
  }>({ open: false, focus: null });
  const controller: BrowserPaletteController = {
    open: (scope?: Scope) => {
      const { activeElement } = document;
      const focus = activeElement instanceof HTMLElement ? activeElement : null;
      setPalette((current) => ({
        open: true,
        scope,
        focus: current.open ? current.focus : focus,
      }));
    },
  };
  return { palette, setPalette, controller };
}
