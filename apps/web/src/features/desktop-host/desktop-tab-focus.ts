import type { DesktopBridgeFocusEvent, DesktopBridgeFocusStateEvent } from "@sigo/desktop-bridge";

import type {
  DesktopHost,
  DesktopTabFocusController,
  DesktopTabFocusRestoreRequest,
} from "./desktop-host.ts";
import {
  captureScrolls,
  findDomActiveTab,
  readTabSelection,
  restoreElementSelection,
  type SavedScroll,
  type SavedTabSelection,
} from "./desktop-tab-focus-dom.ts";
import type { MountedWebTab } from "./desktop-web-tab-pool-state.ts";
import {
  captureActiveEditorInTab,
  restoreCapturedEditor,
  type CapturedEditorFocus,
} from "./editor-focus-registry.ts";

interface SavedPageFocus {
  readonly tabId: string;
  readonly route: string;
  readonly selection?: SavedTabSelection | undefined;
  readonly editor?: CapturedEditorFocus | undefined;
  readonly scrolls: readonly SavedScroll[];
}

export interface DesktopTabFocusHandle extends DesktopTabFocusController {
  setTabElement(tabId: string, node: HTMLDivElement | null): void;
  handleActiveTabChange(previousTabId: string | undefined, nextTabId: string | undefined): void;
  removeTab(tabId: string): void;
  attach(): () => void;
}

function pageKey(tabId: string, route: string): string {
  return `${tabId}|${route}`;
}

/** Page input events blocked while native Scratch/chooser owns focus (defense over WKWebView). */
const SUSPENDED_INPUT_EVENTS = [
  "keydown",
  "keypress",
  "beforeinput",
  "input",
  "paste",
  "compositionstart",
  "compositionupdate",
  "compositionend",
] as const;

/**
 * Owns per-tab caret/selection/editor/scroll capture and generation-guarded restoration for the
 * Desktop Web surface (`SIGO-1191`). Keeps Scratch/chooser focus handoffs from stealing focus
 * through the page's own `window` focus timer and skips stale or off-page restores.
 */
export function createDesktopTabFocusHandle(desktopHost: DesktopHost): DesktopTabFocusHandle {
  const tabNodes = new Map<string, HTMLDivElement>();
  const outerScrollByTab = new Map<string, { readonly top: number; readonly left: number }>();
  const selectionByTab = new Map<string, SavedTabSelection>();
  const pageFocusByKey = new Map<string, SavedPageFocus>();
  let restoringUntilMs = 0;
  let pendingRafId: number | undefined;
  let pendingFocusTimerId: ReturnType<typeof setTimeout> | undefined;
  let explicitHandoffUntil = 0;

  function activeTab(): MountedWebTab | undefined {
    const pool = desktopHost.getTabPool();
    return pool.tabs.find((tab) => tab.tabId === pool.activeTabId);
  }

  function domActiveTab() {
    return findDomActiveTab(tabNodes, activeTab());
  }

  function startRestoreWindow() {
    restoringUntilMs = Date.now() + 120;
  }

  function storePageFocus(
    tabId: string,
    route: string,
    selection: SavedTabSelection | undefined,
    editor: CapturedEditorFocus | undefined,
    scrolls: readonly SavedScroll[] | undefined,
  ) {
    const key = pageKey(tabId, route);
    const existing = pageFocusByKey.get(key);
    const next: SavedPageFocus = {
      tabId,
      route,
      ...((selection ?? existing?.selection) !== undefined && {
        selection: selection ?? existing?.selection,
      }),
      ...((editor ?? existing?.editor) !== undefined && { editor: editor ?? existing?.editor }),
      scrolls: scrolls ?? existing?.scrolls ?? [],
    };
    pageFocusByKey.set(key, next);
    if (pageFocusByKey.size > 16) {
      const oldest = pageFocusByKey.keys().next().value;
      if (oldest !== undefined) pageFocusByKey.delete(oldest);
    }
  }

  function captureTab(
    tabId: string,
    tabNode: HTMLElement,
    route: string,
    fromFocusOnly: boolean,
    includeScrolls: boolean,
    force = false,
  ) {
    if ((!force && Date.now() < restoringUntilMs) || tabNode.inert) return;
    const selection = readTabSelection(
      tabId,
      tabNode,
      route,
      fromFocusOnly,
      selectionByTab.get(tabId),
    );
    if (selection) selectionByTab.set(tabId, selection);
    const editor = captureActiveEditorInTab(tabNode);
    const scrolls = includeScrolls ? captureScrolls(tabNode) : undefined;
    if (!selection && !editor && !scrolls) return;
    storePageFocus(tabId, route, selection, editor, scrolls);
  }

  function captureActiveTab(includeScrolls = false, force = false) {
    const active = domActiveTab();
    if (!active) return;
    captureTab(active.tabId, active.node, active.route, false, includeScrolls, force);
  }

  function cancelPendingFocusTimer() {
    if (pendingFocusTimerId !== undefined) {
      clearTimeout(pendingFocusTimerId);
      pendingFocusTimerId = undefined;
    }
  }

  function restoreSavedPage(
    request: DesktopTabFocusRestoreRequest,
    tabId: string,
    route: string,
    tabNode: HTMLElement,
  ): boolean {
    if (request.tabId && request.tabId !== tabId) return false;
    const savedPage = pageFocusByKey.get(pageKey(tabId, route));
    let restoredSelection = false;
    if (savedPage) {
      startRestoreWindow();
      if (savedPage.editor && restoreCapturedEditor(savedPage.editor, tabNode)) {
        restoredSelection = true;
      } else if (restoreElementSelection(tabNode, route, savedPage.selection, startRestoreWindow)) {
        restoredSelection = true;
      }
      if (savedPage.scrolls.length > 0) {
        startRestoreWindow();
        for (const scroll of savedPage.scrolls) {
          if (!scroll.element.isConnected || !tabNode.contains(scroll.element)) continue;
          scroll.element.scrollTop = scroll.top;
          scroll.element.scrollLeft = scroll.left;
        }
      }
    }
    if (!restoredSelection) {
      restoredSelection = restoreElementSelection(
        tabNode,
        route,
        selectionByTab.get(tabId) ?? savedPage?.selection,
        startRestoreWindow,
      );
    }
    if (restoredSelection) startRestoreWindow();
    return restoredSelection;
  }

  function attemptRestore(request: DesktopTabFocusRestoreRequest, retryOnInert: boolean): boolean {
    if (!desktopHost.isFocusGenerationCurrent(request.generation)) return false;
    if (desktopHost.isPageFocusSuspended()) return false;
    const active = activeTab();
    if (!active) return false;
    if (request.tabId && request.tabId !== active.tabId) return false;
    if (request.route && request.route !== active.route) return false;
    const node = tabNodes.get(active.tabId);
    if (!node) return false;
    if (node.inert) {
      if (retryOnInert) {
        if (pendingRafId !== undefined) cancelAnimationFrame(pendingRafId);
        pendingRafId = requestAnimationFrame(() => {
          pendingRafId = undefined;
          attemptRestore(request, false);
        });
      }
      return true;
    }
    return restoreSavedPage(request, active.tabId, active.route, node);
  }

  function restoreTabFocus(request: DesktopTabFocusRestoreRequest): boolean {
    if (!request.restoreCaret) return false;
    cancelPendingFocusTimer();
    if (!desktopHost.isFocusGenerationCurrent(request.generation)) return false;
    if (desktopHost.isPageFocusSuspended()) return false;
    return attemptRestore(request, true);
  }

  function handleFocusState(event: DesktopBridgeFocusStateEvent) {
    cancelPendingFocusTimer();
    explicitHandoffUntil = Date.now() + 250;
    if (!event.pageFocused) {
      captureActiveTab(true, true);
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== document.body) {
        focused.blur();
      }
    }
  }

  function handleFocusSurface(_event: DesktopBridgeFocusEvent) {
    cancelPendingFocusTimer();
    explicitHandoffUntil = Date.now() + 250;
  }

  function onSelectionChange() {
    if (desktopHost.isPageFocusSuspended()) return;
    captureActiveTab(false);
  }

  function onFocusIn() {
    if (desktopHost.isPageFocusSuspended() || Date.now() < restoringUntilMs) return;
    const active = domActiveTab();
    if (!active) return;
    captureTab(active.tabId, active.node, active.route, true, false);
  }

  function onWindowBlur() {
    if (desktopHost.isPageFocusSuspended()) return;
    captureActiveTab(true);
  }

  function onWindowFocus() {
    if (desktopHost.isPageFocusSuspended() || !document.hasFocus()) return;
    if (Date.now() < explicitHandoffUntil) return;
    cancelPendingFocusTimer();
    startRestoreWindow();
    pendingFocusTimerId = setTimeout(() => {
      pendingFocusTimerId = undefined;
      if (desktopHost.isPageFocusSuspended()) return;
      const active = activeTab();
      if (!active) return;
      attemptRestore(
        {
          tabId: active.tabId,
          route: active.route,
          restoreCaret: true,
          generation: desktopHost.getFocusGeneration(),
        },
        true,
      );
    }, 25);
  }

  function onScroll(event: Event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    for (const [tabId, node] of tabNodes) {
      if (target === node) {
        outerScrollByTab.set(tabId, { top: node.scrollTop, left: node.scrollLeft });
      }
    }
  }

  function removeTab(tabId: string) {
    outerScrollByTab.delete(tabId);
    selectionByTab.delete(tabId);
    const keys: string[] = [];
    pageFocusByKey.forEach((_value, key) => {
      if (key.startsWith(`${tabId}|`)) keys.push(key);
    });
    for (const key of keys) pageFocusByKey.delete(key);
  }

  function handleActiveTabChange(previousTabId: string | undefined, nextTabId: string | undefined) {
    if (previousTabId && previousTabId !== nextTabId) {
      const prevNode = tabNodes.get(previousTabId);
      if (prevNode) {
        outerScrollByTab.set(previousTabId, {
          top: prevNode.scrollTop,
          left: prevNode.scrollLeft,
        });
      }
    }
    if (nextTabId && nextTabId !== previousTabId) {
      const nextNode = tabNodes.get(nextTabId);
      const saved = outerScrollByTab.get(nextTabId);
      if (nextNode && saved) {
        nextNode.scrollTop = saved.top;
        nextNode.scrollLeft = saved.left;
      }
      const next = desktopHost.getTabPool().tabs.find((tab) => tab.tabId === nextTabId);
      if (next && !desktopHost.isPageFocusSuspended()) {
        restoreTabFocus({
          tabId: next.tabId,
          route: next.route,
          restoreCaret: true,
          generation: desktopHost.getFocusGeneration(),
        });
      }
    }
  }

  function onDocumentEventWhileSuspended(event: Event) {
    if (!desktopHost.isPageFocusSuspended()) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  }

  function attach(): () => void {
    const offClose = desktopHost.onCloseTab(removeTab);
    const offState = desktopHost.onFocusState(handleFocusState);
    const offSurface = desktopHost.onFocusSurface(handleFocusSurface);
    const offNavCapture = desktopHost.onNavigate(() => {
      const active = domActiveTab();
      if (!active) return;
      captureTab(active.tabId, active.node, active.route, false, true);
    });
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("focusin", onFocusIn);
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("scroll", onScroll, true);
    for (const type of SUSPENDED_INPUT_EVENTS) {
      window.addEventListener(type, onDocumentEventWhileSuspended, {
        capture: true,
        passive: false,
      });
    }
    return () => {
      if (pendingRafId !== undefined) cancelAnimationFrame(pendingRafId);
      cancelPendingFocusTimer();
      offClose();
      offState();
      offSurface();
      offNavCapture();
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("scroll", onScroll, true);
      for (const type of SUSPENDED_INPUT_EVENTS) {
        window.removeEventListener(type, onDocumentEventWhileSuspended, { capture: true });
      }
    };
  }

  return {
    captureActiveTab,
    restoreTabFocus,
    setTabElement(tabId, node) {
      if (node) tabNodes.set(tabId, node);
      else tabNodes.delete(tabId);
    },
    handleActiveTabChange,
    removeTab,
    attach,
  };
}
