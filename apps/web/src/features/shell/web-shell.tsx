import type { Scope } from "@sigo/commands";
import { isRelayId } from "@sigo/relay/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useLocation,
  useNavigate,
  useParams,
  useRouteContext,
  useSearch,
} from "@tanstack/react-router";
import { useEffect, useEffectEvent, useMemo, useState, type ReactNode } from "react";

import { accountEnvironmentsQuery } from "../account/account-session.ts";
import { BrowserAccountServiceContext } from "../account/account-transport.ts";
import { botLink } from "../bots/bot-links.ts";
import { useBotsSidebarHidden } from "../bots/bots-api.ts";
import { buildBotsSidebarSection } from "../bots/bots-sidebar.tsx";
import { NewBotDialog } from "../bots/new-bot-dialog.tsx";
import { shownComputers } from "../computers/workbench-computers.ts";
import {
  EnvironmentContext,
  environmentSessionForRoute,
  type EnvironmentSession,
} from "../environment/environment-context.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";
import { readFocusedPane, readPeekedTerminal } from "../environment/terminal-place.ts";
import { useTrustedComputers } from "../environment/trusted-computers.ts";
import { AccountInboxContext, useCreateAccountInbox } from "../inbox/account-inbox.ts";
import { PeekProvider } from "../peek/peek-slot.tsx";
import { useWebAccessState } from "../security/access-scopes.ts";
import { SettingsDialog } from "../settings/settings-dialog.tsx";
import {
  atClosedWorkbench,
  webWorkbenchClosed,
} from "../web-workbench-closed/web-workbench-closed.ts";
import { useAccountWorkspaceInbox } from "../workspaces/workspace-inbox-items.tsx";
import {
  BrowserCommandPalette,
  BrowserPaletteContext,
  type BrowserPaletteController,
} from "./browser-command-palette.tsx";
import { BrowserRightRailChrome, useBrowserRightRail } from "./browser-right-rail.tsx";
import { CloseNotice } from "./close-notice.tsx";
import { lastLocationOf, recordLastLocation } from "./last-location.ts";
import { placesInFront, useRecordedVisits } from "./palette-visits.ts";
import { markWorkbenchShown } from "./restore-location.ts";
import {
  BotRightRailBridgeContext,
  FilesRailContext,
  RightRailHostBridgeContext,
} from "./right-rail-context.ts";
import { SidebarToggle, useSidebarDrawer } from "./sidebar-drawer.tsx";
import { SearchButton, Sidebar, type PageInFront } from "./sidebar/sidebar.tsx";
import { useSidebarBots } from "./sidebar/use-sidebar-bots.ts";

// The browser workbench (ADR-0098): one frame around every page after sign-in. It stays mounted
// while the page changes. Desktop hosts the same pages without it.

const NO_COMPUTERS: readonly string[] = [];

type RouteSearch = ReturnType<typeof useShellAddress>["search"];

function useShellAddress() {
  const search = useSearch({ strict: false });
  const params = useParams({ strict: false });
  const environmentId =
    params.environmentId && isRelayId(params.environmentId) ? params.environmentId : undefined;
  return { search, params, environmentId };
}

function pageInFront(
  params: ReturnType<typeof useShellAddress>["params"],
  search: RouteSearch,
  environmentId: string | undefined,
  focusedTerminal: string | undefined,
): PageInFront {
  if (search.workspaces) return { kind: "workspaces" };
  if (search.explainers) return { kind: "explainers" };
  if (!environmentId) return { kind: "home" };
  const { coreId, terminalId, botId } = params;
  const terminal = coreId && terminalId ? { coreId, terminalId } : undefined;
  const space =
    !terminal && !botId && search.core && search.space
      ? { coreId: search.core, spaceId: search.space }
      : undefined;
  return {
    kind: "computer",
    environmentId,
    terminal:
      space && focusedTerminal ? { coreId: space.coreId, terminalId: focusedTerminal } : terminal,
    space,
    computer: !terminal && !botId && !space,
  };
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
  const { environmentId, params, search } = useShellAddress();
  const context = useRouteContext({ from: "__root__" });
  const covered = Boolean(search.explainers || search.workspaces);
  const closed = atClosedWorkbench(params, search, covered);
  const session = useWebAccessState(() =>
    environmentId && !closed
      ? environmentSessionForRoute(context, service, environmentId)
      : undefined,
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

/** Remembers the page for the next visit, once a computer that it names has answered or was known. */
function useRecordedLocation(
  service: URL,
  accountId: string,
  /** Whether the computer in front has answered this browser. */
  known: boolean,
) {
  const { params, search, environmentId } = useShellAddress();
  const queryClient = useQueryClient();
  const location = lastLocationOf(environmentId ? params : {}, search);
  const unknown =
    location === undefined
      ? params.environmentId !== undefined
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
  const { params, search, environmentId } = useShellAddress();
  const href = useLocation({ select: (location) => location.href });
  const terminalInFront = useLocation({
    select: ({ state }) => readPeekedTerminal(state) ?? readFocusedPane(state)?.terminalId,
  });
  const inFront = pageInFront(params, search, environmentId, terminalInFront);
  const visited = useVisitedComputers(inFront);
  // Without a session the page is closed (`atClosedWorkbench`) and nothing may reach the computer.
  const opened =
    session && environmentId && visited.includes(environmentId) ? environmentId : undefined;
  const list = useQuery(accountEnvironmentsQuery(service));
  const listed = list.data?.environments;
  // One opened by its address stays listed: its page reads the Spaces that the sidebar keeps current.
  const computers = useMemo(() => {
    if (!listed) return undefined;
    const offered = new Set(shownComputers(listed));
    return listed.filter((item) => offered.has(item) || visited.includes(item.id));
  }, [listed, visited]);
  const closed = webWorkbenchClosed();
  // One that this build does not offer may trust this browser from another build.
  const trustedComputers = useTrustedComputers(service, accountId, environmentId).filter(
    (id) => !listed?.some((item) => item.id === id) || computers?.some((item) => item.id === id),
  );
  // Only the workbench reads computers that are not open.
  const trusted = closed ? NO_COMPUTERS : trustedComputers;
  const known =
    useEnvironmentTopology(session?.client, false, session !== undefined).projection !== undefined;
  useRecordedLocation(service, accountId, known);
  const inbox = useCreateAccountInbox({
    service,
    computers: closed ? undefined : computers,
    trusted,
    answering: known && !closed ? environmentId : undefined,
  });

  const activeBot =
    inFront.kind === "computer" && params.botId
      ? { environmentId: inFront.environmentId, botId: params.botId }
      : undefined;
  const { toggleButtonRef, setHostElement, ...rail } = useBrowserRightRail(
    activeBot,
    !closed && inFront.kind === "computer" && inFront.space !== undefined,
  );
  const { toggleRef: sidebarToggleRef, sidebarRef, pageRef, ...drawer } = useSidebarDrawer(href);
  const { sidebar } = drawer.layout;

  const places = placesInFront(inFront, params.botId);
  useRecordedVisits(places[0], known);
  const { palette, setPalette, controller: paletteController } = usePaletteState();
  const bots = useBotsOfAccount(service, session, opened, computers, trusted, activeBot?.botId);
  const onSearch = () => paletteController.open();
  const workspaceItems = useAccountWorkspaceInbox(true).items.length;
  const needsYou = workspaceItems + inbox.needsYou > 0;

  return (
    <AccountInboxContext value={inbox}>
      <BrowserPaletteContext value={paletteController}>
        <RightRailHostBridgeContext value={rail.hostValue}>
          <BotRightRailBridgeContext value={rail.botController}>
            <FilesRailContext value={rail.filesController}>
              <div
                className="workbench-shell"
                style={rail.shellStyle}
                data-sidebar={sidebar}
                data-one-pane={drawer.layout.onePane ? "true" : undefined}
                data-right-rail-profile={rail.profile}
                data-right-rail={
                  rail.profile === "none" ? undefined : rail.open ? "open" : "closed"
                }
                data-right-rail-phase={rail.hostValue.phase}
                data-right-rail-overlay={rail.overlay ? "true" : undefined}
                data-shell-dragging={rail.dragging ? "true" : undefined}
              >
                <SidebarToggle
                  ref={sidebarToggleRef}
                  open={sidebar !== "folded"}
                  needsYou={needsYou}
                  onToggle={drawer.toggle}
                />
                {/* Mounted while folded: it keeps the Spaces of the open computers current. */}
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
                  <Sidebar
                    service={service}
                    computers={computers}
                    onRetryComputers={list.isError ? () => void list.refetch() : undefined}
                    visited={visited}
                    trusted={trusted}
                    inFront={inFront}
                    botsSection={bots.section}
                    onSearch={() => {
                      drawer.choose();
                      onSearch();
                    }}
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
                  {children}
                </div>
                <BrowserRightRailChrome
                  rail={rail}
                  setHostElement={setHostElement}
                  toggleButtonRef={toggleButtonRef}
                />
                {!closed && <CloseNotice />}
                <SettingsDialog />
                <BrowserCommandPalette
                  service={service}
                  computers={computers}
                  readable={opened && !closed ? [opened, ...trusted] : trusted}
                  current={places}
                  returnFocus={palette.focus}
                  onOpen={paletteController.open}
                  open={palette.open}
                  onOpenChange={(open) => setPalette((current) => ({ ...current, open }))}
                  initialScope={palette.scope}
                  bots={bots.list}
                  {...(bots.onNewBot && { onNewBot: bots.onNewBot })}
                />
                {bots.dialog}
              </div>
            </FilesRailContext>
          </BotRightRailBridgeContext>
        </RightRailHostBridgeContext>
      </BrowserPaletteContext>
    </AccountInboxContext>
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

/** The Bots of the account and the way to a new one, also on a page without a computer. */
function useBotsOfAccount(
  service: URL,
  session: EnvironmentSession | undefined,
  opened: string | undefined,
  computers: Parameters<typeof useSidebarBots>[2] | undefined,
  trusted: readonly string[],
  selectedBotId: string | undefined,
) {
  const navigate = useNavigate();
  const context = useRouteContext({ from: "__root__" });
  const [open, setOpen] = useState(true);
  const [creating, setCreating] = useState(false);
  const { hidden, hide } = useBotsSidebarHidden();
  const maker =
    computers?.find(({ id }) => id === opened) ??
    computers?.find(({ id, online }) => online && trusted.includes(id));
  const makerId = opened ?? maker?.id;
  const anyId = makerId ?? computers?.[0]?.id;
  const reach = useWebAccessState(() =>
    anyId ? environmentSessionForRoute(context, service, anyId) : undefined,
  );
  const { bots, presenceByEnv } = useSidebarBots(session ?? reach, opened, computers ?? []);
  const onNewBot = makerId ? () => setCreating(true) : undefined;
  return {
    list: bots,
    onNewBot,
    section: hidden
      ? undefined
      : buildBotsSidebarSection({
          bots,
          presenceByEnv,
          selectedBotId,
          open,
          onOpenChange: setOpen,
          onNewBot,
          onHide: hide,
        }),
    dialog: makerId && reach && (
      <EnvironmentContext value={reach}>
        <NewBotDialog
          key={makerId}
          open={creating}
          onOpenChange={setCreating}
          environmentId={makerId}
          computerName={maker?.name ?? "This computer"}
          localOnline={maker?.online ?? true}
          onCreated={(bot) => {
            setCreating(false);
            void navigate(botLink(bot.environmentId, bot.id));
          }}
        />
      </EnvironmentContext>
    ),
  };
}
