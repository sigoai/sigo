import type { Scope } from "@sigo/commands";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { BookOpen, FolderKanban, Laptop, Search, Settings } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { cn, SplitSidebar } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { Brand } from "../account/account-chrome.tsx";
import { accountEnvironmentsQuery } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { botLink } from "../bots/bot-links.ts";
import {
  useAccountBots,
  useBotsSidebarHidden,
  type AccountBotEnvironmentInput,
} from "../bots/bots-api.ts";
import { buildBotsSidebarSection } from "../bots/bots-sidebar.tsx";
import { NewBotDialog } from "../bots/new-bot-dialog.tsx";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { shownComputers } from "../computers/workbench-computers.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useOptionalEnvironmentContext } from "../environment/environment-context.ts";
import { useExplainerAccess } from "../explainers/explainer-availability.ts";
import { explainerLink } from "../explainers/explainer-links.ts";
import { SettingsDialog } from "../settings/settings-dialog.tsx";
import { useSettingsLink } from "../settings/use-settings-link.ts";
import {
  useAccountWorkspaceInbox,
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouRows,
} from "../workspaces/workspace-inbox-items.tsx";
import { WORKSPACES_OPEN, workspacesLink } from "../workspaces/workspaces-links.ts";
import { BrowserCommandPalette, BrowserPaletteContext } from "./browser-command-palette.tsx";
import { BrowserRightRailChrome, useBrowserRightRail } from "./browser-right-rail.tsx";
import {
  BotRightRailBridgeContext,
  RightRailHostBridgeContext,
  type BotRightRailTarget,
} from "./right-rail-context.ts";

interface BrowserShellProps {
  readonly children: ReactNode;
  /** Active Bot target when viewing `/computers/$environmentId/bots/$botId`. */
  readonly activeBot?: BotRightRailTarget | undefined;
  /** Optional extra environment IDs whose Bots appear in the sidebar (e.g. cloud environments). */
  readonly botEnvironmentIds?: readonly string[] | undefined;
  readonly botEnvMeta?:
    | readonly {
        readonly environmentId: string;
        readonly name?: string | undefined;
        readonly offline?: boolean | undefined;
        readonly isCloud?: boolean | undefined;
      }[]
    | undefined;
}

function navLinkClass(active: boolean) {
  return cn(
    "flex h-7.5 items-center gap-2 rounded-row px-2 text-body no-underline! transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
    active
      ? "bg-fill-selected font-semibold text-fg!"
      : "text-fg-muted! hover:bg-fill-hover hover:text-fg!",
  );
}

/**
 * Group A Browser Web Shell (ADR-0087 §6):
 * Provides browser navigation for Workspaces, Workspace Inbox (invitations, access requests,
 * ownership transfers, notifications), Explainers, Bots, Computers, Command palette, and Settings.
 * Never rendered when hosted inside Desktop (`host: "desktop"`).
 */
export function BrowserShell({
  children,
  activeBot,
  botEnvironmentIds,
  botEnvMeta,
}: BrowserShellProps) {
  const desktopHost = useDesktopHost();
  const environment = useOptionalEnvironmentContext();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteScope, setPaletteScope] = useState<Scope | undefined>(undefined);
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [botsOpen, setBotsOpen] = useState(true);
  const [inboxOpen, setInboxOpen] = useState(true);
  const { hidden: botsHidden, hide: hideBots } = useBotsSidebarHidden();

  const search = useSearch({ strict: false });
  const { service } = useAccountScope();
  const explainersAccess = useExplainerAccess();
  const settings = useSettingsLink();
  const cloudUsage = useCloudUsage();
  const environmentsQuery = useQuery(
    service
      ? accountEnvironmentsQuery(service)
      : { queryKey: ["account-environments-inert"], queryFn: skipToken },
  );

  const workspaceInbox = useAccountWorkspaceInbox(true);
  const hasInboxItems = workspaceInbox.items.length > 0 || workspaceInbox.notifications.length > 0;
  const now = useNow(hasInboxItems);

  const { toggleButtonRef, setHostElement, ...rail } = useBrowserRightRail(activeBot);

  const paletteController = useMemo(
    () => ({
      open(initialScope?: Scope) {
        setPaletteScope(initialScope);
        setPaletteOpen(true);
      },
    }),
    [],
  );

  const { effectiveBotEnvIds, effectiveBotEnvMeta } = useMemo(() => {
    if (!environment) {
      return {
        effectiveBotEnvIds: [] as string[],
        effectiveBotEnvMeta: [] as AccountBotEnvironmentInput[],
      };
    }
    const cloudById = new Map(
      (cloudUsage.data?.environments ?? []).map((cloudEnv) => [cloudEnv.environmentId, cloudEnv]),
    );
    const metaById = new Map<string, AccountBotEnvironmentInput>();
    for (const item of botEnvMeta ?? []) metaById.set(item.environmentId, item);
    for (const item of shownComputers(environmentsQuery.data?.environments ?? [])) {
      const cloud = cloudById.get(item.id);
      metaById.set(item.id, {
        environmentId: item.id,
        name: item.name,
        offline: !item.online,
        isCloud: Boolean(cloud),
        ...(cloud && { cloudState: cloud.state }),
        ...(cloud && cloudUsage.data?.exhausted && { quotaExhausted: true }),
      });
    }
    for (const cloudEnv of cloudUsage.data?.environments ?? []) {
      if (!metaById.has(cloudEnv.environmentId)) {
        metaById.set(cloudEnv.environmentId, {
          environmentId: cloudEnv.environmentId,
          name: cloudEnv.name,
          isCloud: true,
          cloudState: cloudEnv.state,
          ...(cloudUsage.data?.exhausted && { quotaExhausted: true }),
        });
      }
    }
    const ids = new Set<string>([environment.environmentId]);
    for (const id of botEnvironmentIds ?? []) ids.add(id);
    for (const id of metaById.keys()) ids.add(id);
    return {
      effectiveBotEnvIds: [...ids],
      effectiveBotEnvMeta: [...metaById.values()],
    };
  }, [
    environment,
    botEnvironmentIds,
    botEnvMeta,
    environmentsQuery.data?.environments,
    cloudUsage.data?.environments,
    cloudUsage.data?.exhausted,
  ]);

  const inWorkspaces = Boolean(search.workspaces);
  const inExplainers = Boolean(search.explainers);
  const onComputersHome = !inWorkspaces && !inExplainers && !environment;

  const navSection = {
    slot: "sidebar-navigation",
    title: "Sigo",
    defaultOpen: true,
    content: (
      <div className="flex flex-col gap-0.5">
        <Link {...workspacesLink(WORKSPACES_OPEN)} className={navLinkClass(inWorkspaces)}>
          <FolderKanban aria-hidden="true" className="size-3.5 flex-none" />
          <span>Workspaces</span>
        </Link>
        {explainersAccess.enabled && (
          <Link {...explainerLink()} className={navLinkClass(inExplainers)}>
            <BookOpen aria-hidden="true" className="size-3.5 flex-none" />
            <span>Explainers</span>
          </Link>
        )}
        <Link to="/" search={{}} className={navLinkClass(onComputersHome)}>
          <Laptop aria-hidden="true" className="size-3.5 flex-none" />
          <span>My computers</span>
        </Link>
      </div>
    ),
  };

  const inboxSection = {
    slot: "sidebar-inbox",
    title: "Inbox",
    open: inboxOpen,
    onOpenChange: setInboxOpen,
    adornment:
      workspaceInbox.items.length > 0 ? (
        <span className="grid h-4.5 min-w-4.5 flex-none place-items-center rounded-capsule bg-status-attention px-1.25 text-caption font-semibold text-fg-on-accent">
          {workspaceInbox.items.length}
        </span>
      ) : undefined,
    content:
      workspaceInbox.api && hasInboxItems ? (
        <div className="flex flex-col gap-2">
          {workspaceInbox.items.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="px-2 text-caption font-medium text-fg-subtle">Needs you</span>
              <WorkspaceInboxNeedsYouRows
                api={workspaceInbox.api}
                items={workspaceInbox.items}
                now={now}
              />
            </div>
          )}
          {workspaceInbox.notifications.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="px-2 text-caption font-medium text-fg-subtle">Done</span>
              <WorkspaceInboxDoneRows
                api={workspaceInbox.api}
                notifications={workspaceInbox.notifications}
                now={now}
              />
            </div>
          )}
        </div>
      ) : (
        <p className="m-0 px-2 py-1 text-caption text-fg-subtle">All caught up</p>
      ),
  };

  return (
    <BrowserPaletteContext value={paletteController}>
      <RightRailHostBridgeContext value={rail.hostValue}>
        <BotRightRailBridgeContext value={rail.botController}>
          <div
            className="workbench-shell"
            style={rail.shellStyle}
            data-right-rail-profile={rail.profile}
            data-right-rail={rail.profile === "none" ? undefined : rail.open ? "open" : "closed"}
            data-right-rail-phase={rail.hostValue.phase}
            data-right-rail-overlay={rail.overlay ? "true" : undefined}
            data-shell-dragging={rail.dragging ? "true" : undefined}
          >
            <aside aria-label="Sidebar" className="workbench-sidebar">
              <div className="workbench-sidebar-inner flex h-full flex-col bg-surface-ground text-fg">
                <div data-slot="shell-left-anchor" className="workbench-titlebar gap-1.5 px-2.5">
                  <Brand />
                  <button
                    type="button"
                    aria-label="Jump to terminal or Space"
                    title="Command palette"
                    onClick={() => paletteController.open()}
                    className="ml-auto inline-flex h-7 flex-1 cursor-pointer items-center gap-1.5 rounded-row border-0 bg-fill-regular px-2 text-label text-fg-subtle transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
                  >
                    <Search aria-hidden="true" className="size-3.5 flex-none" />
                    <span className="truncate">Search…</span>
                  </button>
                </div>
                {environment && !botsHidden ? (
                  <EnvironmentSidebarBody
                    environmentIds={effectiveBotEnvIds}
                    envMeta={effectiveBotEnvMeta}
                    selectedBotId={activeBot?.botId}
                    botsOpen={botsOpen}
                    onBotsOpenChange={setBotsOpen}
                    onNewBot={() => setNewBotOpen(true)}
                    onHideBots={hideBots}
                    navSection={navSection}
                    inboxSection={inboxSection}
                    paletteOpen={paletteOpen}
                    paletteScope={paletteScope}
                    onPaletteOpenChange={setPaletteOpen}
                    newBotOpen={newBotOpen}
                    onNewBotOpenChange={setNewBotOpen}
                    defaultEnvironmentId={environment.environmentId}
                  />
                ) : (
                  <>
                    <SplitSidebar top={navSection} bottom={inboxSection} />
                    <BrowserCommandPalette
                      open={paletteOpen}
                      onOpenChange={setPaletteOpen}
                      initialScope={paletteScope}
                    />
                  </>
                )}
                {desktopHost ? null : (
                  <footer
                    aria-label="Footer"
                    className="flex flex-none items-center justify-between gap-2 border-t border-line-hair px-2.5 py-2"
                  >
                    <Link
                      {...settings}
                      className="flex h-7.5 flex-1 items-center gap-2 rounded-row px-2 text-body text-fg-muted! no-underline! transition-colors hover:bg-fill-hover hover:text-fg!"
                    >
                      <Settings aria-hidden="true" className="size-3.5 flex-none" />
                      <span>Settings</span>
                    </Link>
                  </footer>
                )}
              </div>
            </aside>
            <div className="window-scene-slot">{children}</div>
            <BrowserRightRailChrome
              rail={rail}
              setHostElement={setHostElement}
              toggleButtonRef={toggleButtonRef}
            />
            <SettingsDialog />
          </div>
        </BotRightRailBridgeContext>
      </RightRailHostBridgeContext>
    </BrowserPaletteContext>
  );
}

function EnvironmentSidebarBody({
  environmentIds,
  envMeta,
  selectedBotId,
  botsOpen,
  onBotsOpenChange,
  onNewBot,
  onHideBots,
  navSection,
  inboxSection,
  paletteOpen,
  paletteScope,
  onPaletteOpenChange,
  newBotOpen,
  onNewBotOpenChange,
  defaultEnvironmentId,
}: {
  readonly environmentIds: readonly string[];
  readonly envMeta: readonly AccountBotEnvironmentInput[];
  readonly selectedBotId: string | undefined;
  readonly botsOpen: boolean;
  readonly onBotsOpenChange: (open: boolean) => void;
  readonly onNewBot: () => void;
  readonly onHideBots: () => void;
  readonly navSection: Parameters<typeof SplitSidebar>[0]["top"];
  readonly inboxSection: Parameters<typeof SplitSidebar>[0]["bottom"];
  readonly paletteOpen: boolean;
  readonly paletteScope: Scope | undefined;
  readonly onPaletteOpenChange: (open: boolean) => void;
  readonly newBotOpen: boolean;
  readonly onNewBotOpenChange: (open: boolean) => void;
  readonly defaultEnvironmentId: string;
}) {
  const { bots, presenceByEnv } = useAccountBots(environmentIds, envMeta, true);
  const botsSection = buildBotsSidebarSection({
    bots,
    presenceByEnv,
    selectedBotId,
    open: botsOpen,
    onOpenChange: onBotsOpenChange,
    onNewBot,
    onHide: onHideBots,
  });
  const navigate = useNavigate();
  const currentEnvMeta = envMeta.find((item) => item.environmentId === defaultEnvironmentId);
  return (
    <>
      <SplitSidebar leading={botsSection} top={navSection} bottom={inboxSection} />
      <BrowserCommandPalette
        open={paletteOpen}
        onOpenChange={onPaletteOpenChange}
        initialScope={paletteScope}
        bots={bots}
        onNewBot={onNewBot}
      />
      <NewBotDialog
        open={newBotOpen}
        onOpenChange={onNewBotOpenChange}
        environmentId={defaultEnvironmentId}
        computerName={currentEnvMeta?.name ?? "This computer"}
        localOnline={!currentEnvMeta?.offline}
        onCreated={(bot) => {
          onNewBotOpenChange(false);
          void navigate(botLink(bot.environmentId, bot.id));
        }}
      />
    </>
  );
}
