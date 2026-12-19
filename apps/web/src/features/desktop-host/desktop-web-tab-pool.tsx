import { useEffect, useRef } from "react";

import { AccessTokensSection } from "../access-tokens/access-tokens-section.tsx";
import { BrowserAccountServiceContext } from "../account/account-transport.ts";
import { MyComputersPage } from "../computers/my-computers-page.tsx";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { DesktopAppearance } from "../settings/desktop-appearance.tsx";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import {
  DesktopAccountDevicesSurface,
  DesktopBotSurface,
  DesktopModelsSurface,
} from "./desktop-environment-views.tsx";
import type { DesktopHost } from "./desktop-host.ts";
import { parseDesktopWebRoute, type MountedWebTab } from "./desktop-web-tab-pool-state.ts";
import { useDesktopHostTabPool } from "./use-desktop-host.ts";

interface DesktopHostSurfaceProps {
  readonly desktopHost: DesktopHost;
  readonly service: URL;
  readonly accountName: string;
  readonly accountImage?: string | null | undefined;
  readonly initialRoute: string;
}

function DesktopWebTabContent({
  desktopHost,
  tab,
  service,
  accountName,
  accountImage,
}: {
  readonly desktopHost: DesktopHost;
  readonly tab: MountedWebTab;
  readonly service: URL;
  readonly accountName: string;
  readonly accountImage?: string | null | undefined;
}) {
  const target = parseDesktopWebRoute(tab.route);

  if (target.kind === "settings-tokens") {
    return (
      <main
        data-layout="settings"
        className="mx-auto flex min-h-dvh max-w-180 flex-col gap-6 bg-surface-ground px-8 pt-6 pb-8 text-fg"
      >
        <h1 className="m-0 text-headline font-semibold text-fg">Personal access tokens</h1>
        <AccessTokensSection />
      </main>
    );
  }

  if (target.kind === "settings-appearance") {
    return (
      <main
        data-layout="settings"
        className="mx-auto flex min-h-dvh max-w-180 flex-col gap-6 bg-surface-ground px-8 pt-6 pb-8 text-fg"
      >
        <h1 className="m-0 text-headline font-semibold text-fg">Appearance</h1>
        <DesktopAppearance />
      </main>
    );
  }

  if (target.kind === "settings-account") {
    return (
      <DesktopAccountDevicesSurface
        desktopHost={desktopHost}
        service={service}
        accountName={accountName}
        environmentId={target.environmentId}
      />
    );
  }

  if (target.kind === "settings-models") {
    return <DesktopModelsSurface service={service} environmentId={target.environmentId} />;
  }

  if (target.kind === "bot") {
    return (
      <DesktopBotSurface
        service={service}
        botId={target.botId}
        environmentId={target.environmentId}
      />
    );
  }

  if (target.kind === "explainers") {
    return (
      <div
        data-slot={tab.peek ? "desktop-explainer-peek" : "desktop-explainer-tab"}
        className="absolute inset-0 flex flex-col text-fg"
      >
        <ExplainersView requested={target.requested} followUpId={target.followUpId} standalone />
      </div>
    );
  }

  if (target.kind === "workspaces") {
    return (
      <main className="absolute inset-0 m-0 flex h-dvh max-w-none flex-col p-0">
        <WorkspacesView
          requested={target.requested}
          settings={target.settings}
          resource={target.resource}
          tab={target.tab}
          sharedExplainer={target.sharedExplainer}
          taskLabel={target.taskLabel}
          taskStatus={target.taskStatus}
        />
      </main>
    );
  }

  return <MyComputersPage service={service} name={accountName} image={accountImage} />;
}

/**
 * Embedded `host: "desktop"` content shell with a bounded mounted Web tab pool (ADR-0087 §5):
 * - Renders content only (no Web sidebar, no Web tabbar, no Web Command palette, no AccountHeader).
 * - Keeps every open Web tab mounted (up to `MAX_MOUNTED_WEB_TABS`) and hides inactive tabs
 *   instead of unmounting so scroll positions, TipTap selection, and unsaved drafts survive
 *   Web <-> Web and Web <-> Terminal switches.
 * - Evicts closed tabs cleanly on `CloseWebTab`.
 */
interface SavedTabSelection {
  readonly element?: HTMLElement | undefined;
  readonly range?: Range | undefined;
  readonly textStart?: number | undefined;
  readonly textEnd?: number | undefined;
}

export function DesktopHostSurface({
  desktopHost,
  service,
  accountName,
  accountImage,
}: Omit<DesktopHostSurfaceProps, "initialRoute"> & { readonly initialRoute?: string | undefined }) {
  const pool = useDesktopHostTabPool(desktopHost);
  const scrollByTabRef = useRef<Map<string, { readonly top: number; readonly left: number }>>(
    new Map(),
  );
  const selectionByTabRef = useRef<Map<string, SavedTabSelection>>(new Map());
  const tabNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const prevActiveRef = useRef<string | undefined>(pool.activeTabId);

  // Continuously capture per-tab caret, selection, and focused element inside the active Web tab,
  // and clear per-tab scroll/selection state when tabs close.
  useEffect(() => {
    let restoringUntilMs = 0;
    let pendingRafId: number | undefined;
    let pendingFocusTimerId: ReturnType<typeof setTimeout> | undefined;

    const offClose = desktopHost.onCloseTab((tabId) => {
      scrollByTabRef.current.delete(tabId);
      selectionByTabRef.current.delete(tabId);
    });

    const captureActiveTabSelection = (fromFocusOnly = false) => {
      if (Date.now() < restoringUntilMs) return;
      const sel = window.getSelection();
      let rangeNode: Node | undefined;
      let clonedRange: Range | undefined;
      if (sel && sel.rangeCount > 0) {
        const currentRange = sel.getRangeAt(0);
        rangeNode = currentRange.startContainer;
        clonedRange = currentRange.cloneRange();
      }
      const rangeHostEl =
        rangeNode instanceof HTMLElement ? rangeNode : (rangeNode?.parentElement ?? undefined);
      const rangeTabId = rangeHostEl
        ?.closest<HTMLElement>('[data-slot="desktop-web-tab"]')
        ?.getAttribute("data-tab-id");

      const focusedEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      const focusedTabId = focusedEl
        ?.closest<HTMLElement>('[data-slot="desktop-web-tab"]')
        ?.getAttribute("data-tab-id");

      const ownerTabId = rangeTabId || focusedTabId || desktopHost.getTabPool().activeTabId;
      if (!ownerTabId) return;
      const tabNode = tabNodesRef.current.get(ownerTabId);
      if (!tabNode || tabNode.inert) return;

      const activeEl = focusedEl && tabNode.contains(focusedEl) ? focusedEl : undefined;
      const ownedRange =
        clonedRange && tabNode.contains(clonedRange.startContainer) ? clonedRange : undefined;
      if (!activeEl && !ownedRange) return;

      // Never let a bare focusin event clobber an existing saved caret range on the same element.
      const existing = selectionByTabRef.current.get(ownerTabId);
      if (
        fromFocusOnly &&
        existing &&
        existing.element === activeEl &&
        existing.range &&
        existing.range.startContainer.isConnected
      ) {
        return;
      }

      const isTextControl =
        activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;
      selectionByTabRef.current.set(ownerTabId, {
        ...(activeEl ? { element: activeEl } : {}),
        ...(ownedRange ? { range: ownedRange } : {}),
        ...(isTextControl && activeEl.selectionStart !== null
          ? { textStart: activeEl.selectionStart }
          : {}),
        ...(isTextControl && activeEl.selectionEnd !== null
          ? { textEnd: activeEl.selectionEnd }
          : {}),
      });
    };

    const restoreTabCaret = (requestedTabId?: string, retryOnInert = true): boolean => {
      const targetId = requestedTabId || desktopHost.getTabPool().activeTabId;
      if (!targetId) return false;
      const tabNode = tabNodesRef.current.get(targetId);
      if (tabNode && tabNode.inert) {
        if (retryOnInert) {
          if (pendingRafId !== undefined) {
            cancelAnimationFrame(pendingRafId);
          }
          pendingRafId = requestAnimationFrame(() => {
            pendingRafId = undefined;
            restoreTabCaret(targetId, false);
          });
        }
        return true;
      }
      const saved = selectionByTabRef.current.get(targetId);
      if (!saved) return false;
      const rangeToRestore = saved.range?.startContainer.isConnected
        ? saved.range.cloneRange()
        : undefined;
      const elementToFocus = saved.element?.isConnected ? saved.element : undefined;
      restoringUntilMs = Date.now() + 80;
      if (elementToFocus) {
        elementToFocus.focus({ preventScroll: true });
      }
      if (
        (elementToFocus instanceof HTMLInputElement ||
          elementToFocus instanceof HTMLTextAreaElement) &&
        saved.textStart !== undefined &&
        saved.textEnd !== undefined
      ) {
        elementToFocus.setSelectionRange(saved.textStart, saved.textEnd);
        return true;
      }
      if (rangeToRestore) {
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(rangeToRestore);
          return true;
        }
      }
      return Boolean(elementToFocus);
    };

    const onSelectionChange = () => {
      captureActiveTabSelection(false);
    };
    const onFocusIn = () => {
      captureActiveTabSelection(true);
    };
    const onWindowFocus = () => {
      // Hold capture until after WebKit and document-start focus hooks finish settling.
      restoringUntilMs = Date.now() + 120;
      if (pendingFocusTimerId !== undefined) {
        clearTimeout(pendingFocusTimerId);
      }
      pendingFocusTimerId = setTimeout(() => {
        pendingFocusTimerId = undefined;
        restoreTabCaret();
      }, 25);
    };

    const offCaretRestorer = desktopHost.registerTabCaretRestorer((tabId) =>
      restoreTabCaret(tabId),
    );

    const offNavCapture = desktopHost.onNavigate(() => {
      // Snapshot the departing tab's live selection synchronously before React marks it inert.
      captureActiveTabSelection(false);
    });
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("focusin", onFocusIn);
    window.addEventListener("focus", onWindowFocus);
    return () => {
      if (pendingRafId !== undefined) {
        cancelAnimationFrame(pendingRafId);
      }
      if (pendingFocusTimerId !== undefined) {
        clearTimeout(pendingFocusTimerId);
      }
      offClose();
      offCaretRestorer();
      offNavCapture();
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [desktopHost]);

  // Restore saved container scroll positions when switching between mounted Web tabs.
  useEffect(() => {
    const previousId = prevActiveRef.current;
    const nextId = pool.activeTabId;
    if (previousId && previousId !== nextId) {
      const prevNode = tabNodesRef.current.get(previousId);
      if (prevNode) {
        scrollByTabRef.current.set(previousId, {
          top: prevNode.scrollTop,
          left: prevNode.scrollLeft,
        });
      }
    }
    if (nextId && nextId !== previousId) {
      const nextNode = tabNodesRef.current.get(nextId);
      const saved = scrollByTabRef.current.get(nextId);
      if (nextNode && saved) {
        nextNode.scrollTop = saved.top;
        nextNode.scrollLeft = saved.left;
      }
      desktopHost.restoreTabCaret(nextId);
    }
    prevActiveRef.current = nextId;
  }, [desktopHost, pool.activeTabId]);

  useEffect(() => {
    const activeTab = pool.tabs.find((tab) => tab.tabId === pool.activeTabId);
    if (!activeTab) return;
    desktopHost.reportWebRoute({
      tabId: activeTab.tabId,
      route: activeTab.route,
      title: document.title || "Sigo",
      peek: activeTab.peek,
    });
  }, [desktopHost, pool.activeTabId, pool.tabs]);

  return (
    <BrowserAccountServiceContext value={service}>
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
                if (node) tabNodesRef.current.set(tab.tabId, node);
                else tabNodesRef.current.delete(tab.tabId);
              }}
              onScroll={(event) => {
                scrollByTabRef.current.set(tab.tabId, {
                  top: event.currentTarget.scrollTop,
                  left: event.currentTarget.scrollLeft,
                });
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
              <DesktopWebTabContent
                desktopHost={desktopHost}
                tab={tab}
                service={service}
                accountName={accountName}
                accountImage={accountImage}
              />
            </div>
          );
        })}
      </div>
    </BrowserAccountServiceContext>
  );
}
