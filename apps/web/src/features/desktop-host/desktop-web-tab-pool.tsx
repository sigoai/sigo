import { decisionIdSchema, messageSeqSchema, type BotSummary } from "@sigo/bots/contract";
import { buildPageAddress } from "@sigo/commands";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { BrowserAccountServiceContext } from "../account/account-transport.ts";
import { botSearchSchema } from "../bots/bot-links.ts";
import { NewBotContext } from "../bots/new-bot-context.ts";
import { EXPLAINER_LIST } from "../explainers/explainer-links.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { WaitingReport } from "../workspaces/waiting-report.tsx";
import { WorkspacePage } from "../workspaces/workspace-page.tsx";
import { DesktopAccountPage } from "./desktop-account-page.tsx";
import { createDesktopBotPanelHost } from "./desktop-bot-panel-host.ts";
import {
  DesktopBotSurface,
  DesktopConnectorSurface,
  DesktopLocalTaskSurface,
  DesktopNewBotSurface,
} from "./desktop-environment-views.tsx";
import type { DesktopHost } from "./desktop-host.ts";
import { createDesktopTabFocusHandle, type DesktopTabFocusHandle } from "./desktop-tab-focus.ts";
import {
  desktopPageAt,
  type DesktopPage,
  type MountedWebTab,
} from "./desktop-web-tab-pool-state.ts";
import { TabInFrontContext } from "./page-on-screen.ts";
import { useDesktopHostTabPool } from "./use-desktop-host.ts";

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
}: {
  readonly desktopHost: DesktopHost;
  readonly tab: MountedWebTab;
  readonly active: boolean;
  readonly onReplaceRoute: (route: string) => void;
  readonly service: URL;
}) {
  const page = desktopPageAt(tab.route);
  const [newBot, setNewBot] = useState(false);
  // One for the life of the tab: a Bot page given another one says goodbye to the first.
  const [panelHost] = useState(() => createDesktopBotPanelHost(desktopHost, tab.tabId));
  // A tab has one route and no way back, so every step replaces it.
  const goTo = (next: DesktopPage) => onReplaceRoute(buildPageAddress(next));
  const goToBot = (bot: BotSummary) =>
    goTo({ kind: "bot", environmentId: bot.environmentId, botId: bot.id });

  // The initial tab and a dismissed dialog have no page of their own.
  if (!page || page.kind === "home") return null;
  switch (page.kind) {
    case "bot": {
      const { kind, environmentId, botId } = page;
      const { conversation, outside, decision, connectors } = botSearchSchema.parse(page);
      const message = messageSeqSchema.safeParse(page.message).data;
      return (
        <DesktopBotSurface
          service={service}
          botId={botId}
          environmentId={environmentId}
          panelHost={panelHost}
          decision={decision}
          request={{
            connectors,
            outside,
            task: decisionIdSchema.safeParse(page.task).data,
            message: message === undefined ? undefined : Number(message),
            onTaken: () => goTo({ kind, environmentId, botId, conversation, decision }),
          }}
          address={{
            id: conversation,
            go: (id, how) =>
              goTo({
                kind,
                environmentId,
                botId,
                conversation: id,
                ...(how === "card" && { decision }),
              }),
          }}
        />
      );
    }

    case "newBot":
      return (
        <DesktopNewBotSurface
          service={service}
          environmentId={page.environmentId}
          active={active}
          onClose={() => goTo({ kind: "home" })}
          onCreated={goToBot}
        />
      );

    case "connector":
      return (
        <DesktopConnectorSurface
          service={service}
          connectionId={page.connectionId}
          environmentId={page.environmentId}
          active={active}
          onClose={() => goTo({ kind: "home" })}
        />
      );

    case "localTask": {
      const { environmentId, botId, taskId } = page;
      // Its dialog would lie over the tab in front.
      if (!active) return null;
      return (
        <DesktopLocalTaskSurface
          service={service}
          environmentId={environmentId}
          botId={botId}
          taskId={taskId}
          onOpenChat={(outside) => goTo({ kind: "bot", environmentId, botId, outside })}
          onClose={() => goTo({ kind: "home" })}
        />
      );
    }

    case "explainers":
    case "explainer":
      return (
        <DesktopPageCard peek={tab.peek}>
          <DesktopAccountPage desktopHost={desktopHost} service={service}>
            {() => (
              <ExplainersView
                requested={page.kind === "explainer" ? page.explainerId : EXPLAINER_LIST}
                standalone
              />
            )}
          </DesktopAccountPage>
        </DesktopPageCard>
      );

    default:
      return (
        <DesktopPageCard>
          <DesktopAccountPage desktopHost={desktopHost} service={service}>
            {() => (
              <main className="m-0 flex min-h-0 w-full max-w-none flex-1 flex-col p-0">
                <NewBotContext value={() => setNewBot(true)}>
                  <WorkspacePage page={page} />
                </NewBotContext>
                {newBot && (
                  <DesktopNewBotSurface
                    service={service}
                    active={active}
                    onClose={() => setNewBot(false)}
                    onCreated={(bot) => {
                      setNewBot(false);
                      goToBot(bot);
                    }}
                  />
                )}
              </main>
            )}
          </DesktopAccountPage>
        </DesktopPageCard>
      );
  }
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
}: {
  readonly desktopHost: DesktopHost;
  readonly service: URL;
}) {
  const pool = useDesktopHostTabPool(desktopHost);
  const { history, routesByPath } = useRouter();
  const [focusHandle] = useState<DesktopTabFocusHandle>(() =>
    createDesktopTabFocusHandle(desktopHost),
  );
  const prevActiveRef = useRef<string | undefined>(pool.activeTabId);

  useEffect(() => {
    let fromNative = false;
    const restorePageRoute = () => {
      const state = desktopHost.getTabPool();
      const tab = state.tabs.find((item) => item.tabId === state.activeTabId);
      if (!tab || history.location.href === tab.route || !desktopPageAt(tab.route)) return;
      fromNative = true;
      try {
        history.replace(tab.route, undefined, { ignoreBlocker: true });
      } finally {
        fromNative = false;
      }
    };
    const offNavigate = desktopHost.onNavigate(restorePageRoute);
    const offClose = desktopHost.onCloseTab(restorePageRoute);
    const offHistory = history.subscribe(({ location }) => {
      // A page of the browser only, such as `/login`, sends Desktop back by itself.
      if (fromNative || (location.pathname !== "/" && location.pathname in routesByPath)) return;
      const page = desktopPageAt(location.href);
      if (!page) {
        // A computer and what is on it are native.
        restorePageRoute();
        return;
      }
      // Settings are a native window: the page asks for them and stays where it is.
      if (page.settings) {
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
  }, [desktopHost, history, routesByPath]);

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
      <WaitingReport desktopHost={desktopHost} />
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
                />
              </TabInFrontContext>
            </div>
          );
        })}
      </div>
    </BrowserAccountServiceContext>
  );
}
