import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { BrowserAccountServiceContext } from "../account/account-transport.ts";
import { MyComputersPage } from "../computers/my-computers-page.tsx";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { NewWorkspacePage } from "../workspaces/new-workspace-page.tsx";
import { WorkspaceInboxReport } from "../workspaces/workspace-inbox-report.tsx";
import { WorkspaceRequestDialog } from "../workspaces/workspace-request-dialog.tsx";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import { createDesktopBotPanelHost } from "./desktop-bot-panel-host.ts";
import {
  DesktopBotSurface,
  DesktopConnectorSurface,
  DesktopLocalTaskSurface,
  DesktopFirstBotSurface,
  DesktopNewBotSurface,
} from "./desktop-environment-views.tsx";
import { DesktopHostAuthPending } from "./desktop-host-auth-pending.tsx";
import type { DesktopHost } from "./desktop-host.ts";
import { DesktopSignedOutPage } from "./desktop-signed-out-page.tsx";
import { createDesktopTabFocusHandle, type DesktopTabFocusHandle } from "./desktop-tab-focus.ts";
import {
  desktopBotRoute,
  parseDesktopWebRoute,
  type MountedWebTab,
} from "./desktop-web-tab-pool-state.ts";
import { TabInFrontContext } from "./page-on-screen.ts";
import { useDesktopHostTabPool } from "./use-desktop-host.ts";

interface DesktopHostSurfaceProps {
  readonly desktopHost: DesktopHost;
  readonly service: URL;
  /** Null while signed out: what is kept on this computer works, and the other pages offer to sign in. */
  readonly account: { readonly name: string } | null;
  readonly initialRoute: string;
}

/**
 * The one card of a page that does not draw its own (rules M1 and M2). A peek is inside a card of
 * the native window; it is the same element, so a peek that becomes a page keeps what is in it.
 */
function DesktopPageCard({
  peek = false,
  children,
}: {
  readonly peek?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-slot={peek ? "desktop-explainer-peek" : "desktop-page-card"}
      className={cn("absolute flex flex-col text-fg", peek && "inset-0")}
    >
      {children}
    </div>
  );
}

function DesktopWebTabContent({
  desktopHost,
  tab,
  active,
  onReplaceRoute,
  service,
  account,
}: {
  readonly desktopHost: DesktopHost;
  readonly tab: MountedWebTab;
  readonly active: boolean;
  readonly onReplaceRoute: (route: string) => void;
  readonly service: URL;
  readonly account: DesktopHostSurfaceProps["account"];
}) {
  const target = parseDesktopWebRoute(tab.route);
  // One for the life of the tab: a Bot page given another one says goodbye to the first.
  const [panelHost] = useState(() => createDesktopBotPanelHost(desktopHost, tab.tabId));

  if (target.kind === "bot") {
    return (
      <DesktopBotSurface
        service={service}
        botId={target.botId}
        environmentId={target.environmentId}
        panelHost={panelHost}
        decision={target.decision}
        request={{
          connectors: target.connectors,
          outside: target.outside,
          onTaken: () => onReplaceRoute(desktopBotRoute(target.botId, target.environmentId ?? "")),
        }}
      />
    );
  }

  if (target.kind === "first-bot") {
    return (
      <DesktopFirstBotSurface
        service={service}
        environmentId={target.environmentId}
        onBot={(bot) => onReplaceRoute(desktopBotRoute(bot.id, bot.environmentId))}
      />
    );
  }

  if (target.kind === "new-bot") {
    return (
      <DesktopNewBotSurface
        service={service}
        environmentId={target.environmentId}
        active={active}
        onClose={() => onReplaceRoute("/")}
        onCreated={(bot) => onReplaceRoute(desktopBotRoute(bot.id, bot.environmentId))}
      />
    );
  }

  if (target.kind === "connector") {
    return (
      <DesktopConnectorSurface
        service={service}
        connectionId={target.connectionId}
        environmentId={target.environmentId}
        active={active}
        onClose={() => onReplaceRoute("/")}
      />
    );
  }

  if (target.kind === "local-task") {
    // Its dialog would lie over the tab in front.
    if (!active) return null;
    return (
      <DesktopLocalTaskSurface
        service={service}
        environmentId={target.environmentId}
        botId={target.botId}
        taskId={target.taskId}
        onOpenChat={(outside) =>
          onReplaceRoute(desktopBotRoute(target.botId, target.environmentId ?? "", outside))
        }
        onClose={() => onReplaceRoute("/")}
      />
    );
  }

  if (!account) {
    if (target.kind === "home")
      return <DesktopHostAuthPending service={service} desktopHost={desktopHost} />;
    return (
      <DesktopPageCard peek={target.kind === "explainers" && tab.peek}>
        <DesktopSignedOutPage
          about={target.kind === "explainers" ? "explainers" : "workspaces"}
          service={service}
          desktopHost={desktopHost}
        />
      </DesktopPageCard>
    );
  }

  if (target.kind === "workspace-request") {
    return (
      <WorkspaceRequestDialog
        requestId={target.requestId}
        active={active}
        onClose={() => onReplaceRoute("/")}
      />
    );
  }

  if (target.kind === "new-workspace") {
    return (
      <NewWorkspacePage
        active={active}
        onClose={() => onReplaceRoute("/")}
        onCreated={({ id }) =>
          onReplaceRoute(`/?${new URLSearchParams({ workspaces: id }).toString()}`)
        }
      />
    );
  }

  if (target.kind === "explainers") {
    return (
      <DesktopPageCard peek={tab.peek}>
        <ExplainersView requested={target.requested} followUpId={target.followUpId} />
      </DesktopPageCard>
    );
  }

  if (target.kind === "workspaces") {
    return (
      <DesktopPageCard>
        <main className="m-0 flex min-h-0 w-full max-w-none flex-1 flex-col p-0">
          <WorkspacesView
            requested={target.requested}
            settings={target.settings}
            resource={target.resource}
            tab={target.tab}
            sharedExplainer={target.sharedExplainer}
            taskLabel={target.taskLabel}
            taskStatus={target.taskStatus}
            taskView={target.taskView}
          />
        </main>
      </DesktopPageCard>
    );
  }

  return (
    <DesktopPageCard>
      <div className="min-h-0 flex-1 overflow-auto">
        <MyComputersPage service={service} name={account.name} />
      </div>
    </DesktopPageCard>
  );
}

/** Where a tab is, as native hears it. */
function reportOf({ requestId, tabId, route, peek }: MountedWebTab) {
  return { requestId, tabId, route, title: document.title || "Sigo", peek };
}

/**
 * Embedded `host: "desktop"` content shell with a bounded mounted Web tab pool (ADR-0087 §5):
 * - Renders content only (no Web sidebar, no Web tabbar, no Web Command palette, no AccountHeader).
 * - Keeps every open Web tab mounted (up to `MAX_MOUNTED_WEB_TABS`) and hides inactive tabs
 *   instead of unmounting so scroll positions, TipTap selection, and unsaved drafts survive
 *   Web <-> Web and Web <-> Terminal switches.
 * - Mirrors native route/history changes without remounting mounted tabs.
 * - Delegates focus/editor/scroll capture and generation-guarded restore to `DesktopTabFocusHandle`
 *   (`SIGO-1191`).
 */
export function DesktopHostSurface({
  desktopHost,
  service,
  account,
}: Omit<DesktopHostSurfaceProps, "initialRoute"> & { readonly initialRoute?: string | undefined }) {
  const pool = useDesktopHostTabPool(desktopHost);
  const history = useRouter().history;
  const [focusHandle] = useState<DesktopTabFocusHandle>(() =>
    createDesktopTabFocusHandle(desktopHost),
  );
  const prevActiveRef = useRef<string | undefined>(pool.activeTabId);

  useEffect(() => {
    let fromNative = false;
    const restorePageRoute = () => {
      const state = desktopHost.getTabPool();
      const tab = state.tabs.find((item) => item.tabId === state.activeTabId);
      if (!tab || history.location.href === tab.route || tab.route.split(/[?#]/, 1)[0] !== "/")
        return;
      fromNative = true;
      try {
        history.replace(tab.route, tab.restored ? { restored: true } : undefined, {
          ignoreBlocker: true,
        });
      } finally {
        fromNative = false;
      }
    };
    const offNavigate = desktopHost.onNavigate(restorePageRoute);
    const offClose = desktopHost.onCloseTab(restorePageRoute);
    const offHistory = history.subscribe(({ location }) => {
      if (fromNative || location.pathname !== "/") return;
      // Settings are a native window: the page asks for them and stays where it is.
      if (new URLSearchParams(location.search).has("settings")) {
        const { tabs, activeTabId } = desktopHost.getTabPool();
        const tab = tabs.find((item) => item.tabId === activeTabId);
        if (!tab) return;
        desktopHost.reportWebRoute({ ...reportOf(tab), route: location.href });
        restorePageRoute();
        return;
      }
      desktopHost.updateActiveTabRoute(location.href);
    });
    restorePageRoute();
    return () => {
      offNavigate();
      offClose();
      offHistory();
    };
  }, [desktopHost, history]);

  useEffect(() => {
    const offController = desktopHost.registerTabFocusController(focusHandle);
    const detach = focusHandle.attach();
    return () => {
      detach();
      offController();
    };
  }, [desktopHost, focusHandle]);

  useEffect(() => {
    const previousId = prevActiveRef.current;
    const nextId = pool.activeTabId;
    if (previousId !== nextId) {
      focusHandle.handleActiveTabChange(previousId, nextId);
    }
    prevActiveRef.current = nextId;
  }, [focusHandle, pool.activeTabId]);

  useEffect(() => {
    const activeTab = pool.tabs.find((tab) => tab.tabId === pool.activeTabId);
    if (!activeTab) return;
    desktopHost.reportWebRoute(reportOf(activeTab));
  }, [desktopHost, pool.activeTabId, pool.tabs]);

  // The tab that asked keeps its new route even if the user switched tabs meanwhile.
  function replaceTabRoute(tab: MountedWebTab, route: string) {
    desktopHost.updateTabRoute(tab.tabId, route);
    if (desktopHost.getTabPool().activeTabId === tab.tabId) {
      history.replace(route, undefined, { ignoreBlocker: true });
      return;
    }
    // The effect above reports only the active tab; native reopens this one from its stored route.
    desktopHost.reportWebRoute({ ...reportOf(tab), route });
  }

  return (
    <BrowserAccountServiceContext value={service}>
      {account && <WorkspaceInboxReport desktopHost={desktopHost} />}
      <div
        data-slot="desktop-web-tab-pool"
        data-host="desktop"
        data-mounted-tabs={String(pool.tabs.length)}
        data-active-tab={pool.activeTabId ?? ""}
        className="relative min-h-dvh w-full bg-surface-ground text-fg"
      >
        {pool.tabs.map((tab) => {
          const active = tab.tabId === pool.activeTabId;
          return (
            <div
              key={tab.tabId}
              ref={(node) => {
                focusHandle.setTabElement(tab.tabId, node);
              }}
              data-slot="desktop-web-tab"
              data-tab-id={tab.tabId}
              data-route={tab.route}
              data-peek={tab.peek ? "true" : "false"}
              data-active={active ? "true" : "false"}
              aria-hidden={!active}
              inert={!active}
              className={
                active
                  ? "pointer-events-auto visible absolute inset-0 z-10 overflow-auto"
                  : "pointer-events-none invisible absolute inset-0 z-0 overflow-auto"
              }
            >
              <TabInFrontContext value={active}>
                <DesktopWebTabContent
                  desktopHost={desktopHost}
                  tab={tab}
                  active={active}
                  onReplaceRoute={(route) => replaceTabRoute(tab, route)}
                  service={service}
                  account={account}
                />
              </TabInFrontContext>
            </div>
          );
        })}
      </div>
    </BrowserAccountServiceContext>
  );
}
