import type { Scope } from "@sigo/commands";
import { FIRST_BOT } from "@sigo/commands/page-routes";
import { isRelayId } from "@sigo/relay/contract";
import { useQueryClient } from "@tanstack/react-query";
import {
  useLocation,
  useMatches,
  useParams,
  useRouteContext,
  useSearch,
} from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { BrowserAccountServiceContext } from "../account/account-transport.ts";
import { FIRST_BOT_ROUTE } from "../bots/bot-links.ts";
import {
  EnvironmentContext,
  environmentSessionForRoute,
  type EnvironmentSession,
} from "../environment/environment-context.ts";
import { readFocusedPane, readPeekedTerminal } from "../environment/terminal-place.ts";
import { useCreateAccountInbox } from "../inbox/account-inbox.ts";
import { useApprovalCard } from "../inbox/approval-card.tsx";
import { placeCounts } from "../inbox/waiting.ts";
import { ShellInbox } from "../lending/lending-host.tsx";
import { PeekProvider } from "../peek/peek-slot.tsx";
import { useWebAccessState } from "../security/access-scopes.ts";
import { SettingsDialog } from "../settings/settings-dialog.tsx";
import {
  BrowserCommandPalette,
  BrowserPaletteContext,
  type BrowserPaletteController,
} from "./browser-command-palette.tsx";
import { BrowserRightRailChrome, useBrowserRightRail } from "./browser-right-rail.tsx";
import { CloseNotice } from "./close-notice.tsx";
import { lastLocationOf, recordLastLocation } from "./last-location.ts";
import { ListFoldedContext } from "./list-folded.ts";
import { Navigation } from "./navigation/navigation.tsx";
import { pageInFront, placeOf, type PageInFront } from "./navigation/page-in-front.ts";
import { placePageOf, type PlacePages } from "./navigation/place-pages.ts";
import { usePlacePages } from "./navigation/use-place-pages.ts";
import { placesInFront, useRecordedVisits } from "./palette-visits.ts";
import { markWorkbenchShown } from "./restore-location.ts";
import { FilesRailContext, RightRailHostContext } from "./right-rail-context.ts";
import { SidebarToggle, useSidebarDrawer } from "./sidebar-drawer.tsx";
import { SearchButton, ShellLists } from "./sidebar/shell-lists.tsx";
import { BotsHomeContext } from "./use-bots-home.ts";
import { useBotsOfAccount } from "./use-bots-of-account.tsx";
import { useShellComputers } from "./use-shell-computers.ts";
import { useShellLocalTasks } from "./use-shell-local-tasks.tsx";
import { useShellPlaces } from "./use-shell-places.ts";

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
  const directory = useShellComputers(service, accountId, session, environmentId, inFront);
  const { computers, visited, opened, answering } = directory;
  const trusted = directory.trusted.ids;
  const pages = useRecordedLocation(service, accountId, answering !== undefined, inFront);
  const inbox = useCreateAccountInbox({
    service,
    computers,
    trusted,
    answering,
  });

  const { toggleButtonRef, setHostElement, ...rail } = useBrowserRightRail(
    inFront.kind === "computer" && inFront.space !== undefined,
  );
  const { toggleRef: sidebarToggleRef, sidebarRef, pageRef, ...drawer } = useSidebarDrawer(href);
  const { sidebar } = drawer.layout;

  const places = placesInFront(inFront);
  useRecordedVisits(places[0], answering !== undefined);
  const { palette, setPalette, controller: paletteController } = usePaletteState();
  const connected = inbox.inboxes
    .filter((it) => it.connected && it.computer.online)
    .map(({ computer }) => computer.id);
  const bots = useBotsOfAccount(
    service,
    session,
    opened,
    connected,
    { computers, failed: directory.failed, retry: directory.retry },
    trusted,
    inFront.kind === "computer" ? inFront.bot : undefined,
  );
  const onSearch = () => paletteController.open();
  const localTasks = useShellLocalTasks(service, directory.nameOf);
  const approval = useApprovalCard();
  const { waiting, botsHome, links } = useShellPlaces({
    href,
    inFront,
    pages,
    directory,
    inbox,
    bots: bots.list,
    drawer,
    openCard: localTasks.openCard,
    openApproval: approval.open,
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
                    onRetry: directory.failed ? directory.retry : undefined,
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
