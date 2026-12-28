import { useEffect, useRef } from "react";

import { BrowserAccountServiceContext } from "../account/account-transport.ts";
import { pageRouteOr } from "../account/page-location.ts";
import { useExplainerAccess } from "../explainers/explainer-availability.ts";
import { useExplainerReplica } from "../explainers/use-explainer-replica.ts";
import { applyAppearance, saveAppearance, startAppearance } from "../settings/appearance.ts";
import { useActiveWorkspaceTasksBridge, useTaskPaletteSource } from "../tasks/index.ts";
import { useWorkspacePaletteSource } from "../workspaces/workspace-palette-items.ts";
import type { DesktopHost } from "./desktop-host.ts";
import {
  searchDesktopPaletteItems,
  type DesktopPaletteSearchSources,
} from "./desktop-palette-search.ts";
import { useDesktopHost } from "./use-desktop-host.ts";
import { useReturnedConnectorSignIn } from "./use-returned-connector-sign-in.ts";

interface SigoWindowCaretHelper {
  __sigoRestoreCaret?: () => boolean;
  __sigoSetFocusSuspended?: (value: boolean) => void;
}

/**
 * Synchronizes native NSH Desktop preferences (`SyncPreferences`), shortcuts (`SyncShortcuts`),
 * focus/caret restoration (`FocusWebSurface`), Explainer summary (`ReportExplainerSummary`),
 * Command palette search over loaded Tasks, Projects, Documents, and Explainers
 * (`PaletteSearchRequest`/`PaletteSearchResponse`), and `WebSurfaceReady`
 * over `sigo.desktop_bridge.v1`.
 *
 * Mounted in `RootLayout` exclusively when running inside an NSH `sigo.webview` (`host: "desktop"`).
 */
export function DesktopHostBridgeSync() {
  const desktopHost = useDesktopHost();
  // It stands above the pages, which name the account service for themselves.
  return (
    <BrowserAccountServiceContext value={desktopHost?.serviceOrigin}>
      <BridgeSync desktopHost={desktopHost} />
    </BrowserAccountServiceContext>
  );
}

function BridgeSync({ desktopHost }: { readonly desktopHost: DesktopHost | undefined }) {
  useReturnedConnectorSignIn(desktopHost);
  const explainerAccess = useExplainerAccess();
  const explainerReplica = useExplainerReplica(explainerAccess);
  const explainerRowsRef = useRef<readonly { id: string; title: string; version: number }[]>([]);
  // Open Workspace Tasks, Projects and Documents from the local replica; empty when no Workspace is loaded.
  const taskSource = useTaskPaletteSource(true);
  const workspaceSource = useWorkspacePaletteSource();
  const workspaceName = useActiveWorkspaceTasksBridge()?.workspace.name;
  const paletteSourcesRef = useRef<Omit<DesktopPaletteSearchSources, "explainers">>({
    taskItems: [],
    workspaceItems: [],
  });
  useEffect(() => {
    paletteSourcesRef.current = {
      taskItems: taskSource.items,
      workspaceItems: workspaceSource.items,
      linkReference: workspaceSource.linkReference,
      workspaceName,
      taskRouteKey: taskSource.routeKey,
    };
  }, [taskSource, workspaceSource, workspaceName]);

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

    const offFocusState = desktopHost.onFocusState((event) => {
      const win = window as unknown as SigoWindowCaretHelper;
      win.__sigoSetFocusSuspended?.(!event.pageFocused);
    });

    const offFocus = desktopHost.onFocusSurface((event) => {
      if (!event.restoreCaret) return;
      if (
        desktopHost.restoreTabFocus({
          tabId: event.tabId,
          route: event.route,
          restoreCaret: event.restoreCaret,
          generation: event.generation,
        })
      ) {
        return;
      }
      const pool = desktopHost.getTabPool();
      const active = pool.tabs.find((tab) => tab.tabId === pool.activeTabId);
      if (!active || active.tabId !== event.tabId) return;
      if (event.route.length > 0 && active.route !== event.route) return;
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
      const items = searchDesktopPaletteItems(req.query, req.limit, {
        ...paletteSourcesRef.current,
        explainers: explainerRowsRef.current,
      });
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
      offFocusState();
      offPaletteSearch();
      stopAppearance();
    };
  }, [desktopHost]);

  return null;
}
