import type { MountedWebTab } from "./desktop-web-tab-pool-state.ts";

export interface SavedTabSelection {
  readonly element?: HTMLElement | undefined;
  readonly range?: Range | undefined;
  readonly textStart?: number | undefined;
  readonly textEnd?: number | undefined;
  readonly route?: string | undefined;
}

export interface SavedScroll {
  readonly element: HTMLElement;
  readonly top: number;
  readonly left: number;
}

const SCROLL_SELECTOR =
  'article, [data-slot="document-editor-content"], [data-slot="task-detail-view"], [data-slot="task-description"], .thin-scroll, [data-slot="document-editor"]';

export function captureScrolls(tabNode: HTMLElement): SavedScroll[] {
  const seen = new Set<HTMLElement>();
  const add = (element: HTMLElement) => {
    if (seen.has(element)) return;
    if (element.scrollTop !== 0 || element.scrollLeft !== 0 || element === tabNode) {
      seen.add(element);
    }
  };
  add(tabNode);
  tabNode.querySelectorAll<HTMLElement>(SCROLL_SELECTOR).forEach(add);
  tabNode.querySelectorAll<HTMLElement>("div, section, article, main").forEach((element) => {
    if (element.scrollTop !== 0 || element.scrollLeft !== 0) add(element);
  });
  return [...seen].map((element) => ({
    element,
    top: element.scrollTop,
    left: element.scrollLeft,
  }));
}

export function findDomActiveTab(
  tabNodes: ReadonlyMap<string, HTMLDivElement>,
  fallback: MountedWebTab | undefined,
): { tabId: string; node: HTMLDivElement; route: string } | undefined {
  const focusedEl =
    document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const focusedTabId = focusedEl
    ?.closest<HTMLElement>('[data-slot="desktop-web-tab"]')
    ?.getAttribute("data-tab-id");
  const selection = window.getSelection();
  const anchor =
    selection && selection.rangeCount > 0 ? selection.getRangeAt(0).startContainer : undefined;
  const anchorEl = anchor instanceof HTMLElement ? anchor : anchor?.parentElement;
  const rangeTabId = anchorEl
    ?.closest<HTMLElement>('[data-slot="desktop-web-tab"]')
    ?.getAttribute("data-tab-id");
  for (const candidateId of [focusedTabId, rangeTabId]) {
    if (!candidateId) continue;
    const node = tabNodes.get(candidateId);
    if (node && !node.inert) {
      return {
        tabId: candidateId,
        node,
        route: node.getAttribute("data-route") || fallback?.route || "/",
      };
    }
  }
  for (const [tabId, node] of tabNodes) {
    if (node.getAttribute("data-active") === "true") {
      return { tabId, node, route: node.getAttribute("data-route") || fallback?.route || "/" };
    }
  }
  const node = fallback ? tabNodes.get(fallback.tabId) : undefined;
  if (!fallback || !node) return undefined;
  return { tabId: fallback.tabId, node, route: fallback.route };
}

export function readTabSelection(
  tabId: string,
  tabNode: HTMLElement,
  route: string,
  fromFocusOnly: boolean,
  existing: SavedTabSelection | undefined,
): SavedTabSelection | undefined {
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
  const ownerTabId = rangeTabId || focusedTabId || tabId;
  if (ownerTabId !== tabId) return undefined;

  const activeEl = focusedEl && tabNode.contains(focusedEl) ? focusedEl : undefined;
  const ownedRange =
    clonedRange && tabNode.contains(clonedRange.startContainer) ? clonedRange : undefined;
  if (!activeEl && !ownedRange) return undefined;
  if (
    fromFocusOnly &&
    existing &&
    existing.route === route &&
    existing.element === activeEl &&
    existing.range &&
    existing.range.startContainer.isConnected
  ) {
    return existing;
  }
  const isTextControl =
    activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;
  return {
    route,
    ...(activeEl ? { element: activeEl } : {}),
    ...(ownedRange ? { range: ownedRange } : {}),
    ...(isTextControl && activeEl.selectionStart !== null
      ? { textStart: activeEl.selectionStart }
      : {}),
    ...(isTextControl && activeEl.selectionEnd !== null ? { textEnd: activeEl.selectionEnd } : {}),
  };
}

export function restoreElementSelection(
  tabNode: HTMLElement,
  route: string,
  saved: SavedTabSelection | undefined,
  markRestoring: () => void,
): boolean {
  const scoped = saved && (saved.route === undefined || saved.route === route) ? saved : undefined;
  if (!scoped) return false;
  const rangeToRestore = scoped.range?.startContainer.isConnected
    ? scoped.range.cloneRange()
    : undefined;
  const elementToFocus =
    scoped.element?.isConnected && tabNode.contains(scoped.element) ? scoped.element : undefined;
  if (!elementToFocus && !rangeToRestore) return false;
  markRestoring();
  if (elementToFocus) {
    elementToFocus.focus({ preventScroll: true });
  }
  if (
    (elementToFocus instanceof HTMLInputElement || elementToFocus instanceof HTMLTextAreaElement) &&
    scoped.textStart !== undefined &&
    scoped.textEnd !== undefined
  ) {
    elementToFocus.setSelectionRange(scoped.textStart, scoped.textEnd);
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
}
