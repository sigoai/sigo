import type { DesktopBridgePaletteSearchResultItemInput } from "@sigo/desktop-bridge";
import { useEffect, useRef } from "react";

import { pageRouteOr } from "../account/page-location.ts";
import { useExplainerAccess } from "../explainers/explainer-availability.ts";
import { useExplainerReplica } from "../explainers/use-explainer-replica.ts";
import { applyAppearance, saveAppearance, startAppearance } from "../settings/appearance.ts";
import { useDesktopHost } from "./use-desktop-host.ts";

interface SigoWindowCaretHelper {
  __sigoRestoreCaret?: () => boolean;
}

/**
 * Synchronizes native NSH Desktop preferences (`SyncPreferences`), shortcuts (`SyncShortcuts`),
 * focus/caret restoration (`FocusWebSurface`), Explainer summary (`ReportExplainerSummary`),
 * Command palette search (`PaletteSearchRequest`/`PaletteSearchResponse`), and `WebSurfaceReady`
 * over `sigo.desktop_bridge.v1`.
 *
 * Mounted in `RootLayout` exclusively when running inside an NSH `sigo.webview` (`host: "desktop"`).
 */
export function DesktopHostBridgeSync() {
  const desktopHost = useDesktopHost();
  const explainerAccess = useExplainerAccess();
  const explainerReplica = useExplainerReplica(explainerAccess);
  const explainerRowsRef = useRef<readonly { id: string; title: string; version: number }[]>([]);

  const activeRows = (explainerReplica?.rows ?? []).filter((row) => row.deletedAt == null);
  const explainerCount = explainerAccess.enabled ? activeRows.length : 0;
  const explainerHasUnread =
    explainerAccess.enabled && activeRows.some((row) => Boolean(row.publicationTerminal));

  useEffect(() => {
    explainerRowsRef.current = activeRows.map((row) => ({
      id: row.id,
      title: row.title,
      version: row.version,
    }));
  }, [activeRows]);

  useEffect(() => {
    if (!desktopHost) return;
    desktopHost.reportExplainerSummary({
      available: explainerAccess.enabled,
      count: explainerCount,
      hasUnread: explainerHasUnread,
    });
  }, [desktopHost, explainerAccess.enabled, explainerCount, explainerHasUnread]);

  useEffect(() => {
    if (!desktopHost) return;
    const stopAppearance = startAppearance();

    const offPrefs = desktopHost.onSyncPreferences((prefs) => {
      saveAppearance({ theme: prefs.theme, density: prefs.density });
      applyAppearance();
      if (prefs.reducedMotion) {
        document.documentElement.dataset.reducedMotion = "true";
      } else {
        delete document.documentElement.dataset.reducedMotion;
      }
    });

    const offShortcuts = desktopHost.onSyncShortcuts((event) => {
      document.documentElement.dataset.desktopGlobalShortcuts = event.globalKeystrokes.join(",");
    });

    const offFocus = desktopHost.onFocusSurface((event) => {
      if (!event.restoreCaret) return;
      if (desktopHost.restoreTabCaret(event.tabId)) return;
      const win = window as unknown as SigoWindowCaretHelper;
      if (win.__sigoRestoreCaret?.() === true) return;
      const tabSelector = event.tabId
        ? `[data-slot="desktop-web-tab"][data-tab-id="${CSS.escape(event.tabId)}"]`
        : '[data-slot="desktop-web-tab"][data-active="true"]';
      const container = document.querySelector(tabSelector);
      const editable = container?.querySelector<HTMLElement>(
        '[contenteditable="true"], textarea, input:not([type="hidden"])',
      );
      editable?.focus({ preventScroll: true });
    });

    const offPaletteSearch = desktopHost.onPaletteSearchRequest((req) => {
      const needle = req.query.trim().toLowerCase();
      const limit = Math.max(1, Math.min(req.limit || 20, 50));
      const items: DesktopBridgePaletteSearchResultItemInput[] = [];
      for (const row of explainerRowsRef.current) {
        if (items.length >= limit) break;
        if (needle && !row.title.toLowerCase().includes(needle)) continue;
        items.push({
          kind: "explainer",
          id: row.id,
          title: row.title,
          subtitle: "Explainer",
          route: `/?explainers=${encodeURIComponent(row.id)}`,
        });
      }
      desktopHost.respondPaletteSearch({
        requestId: req.requestId,
        query: req.query,
        items,
      });
    });

    desktopHost.notifyWebSurfaceReady(pageRouteOr("/"), 1);

    return () => {
      offPrefs();
      offShortcuts();
      offFocus();
      offPaletteSearch();
      stopAppearance();
    };
  }, [desktopHost]);

  return null;
}
