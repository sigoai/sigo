import { useEffect } from "react";

import { pageRouteOr } from "../account/page-location.ts";
import { applyAppearance, saveAppearance, startAppearance } from "../settings/appearance.ts";
import { useDesktopHost } from "./use-desktop-host.ts";

interface SigoWindowCaretHelper {
  __sigoRestoreCaret?: () => boolean;
}

/**
 * Synchronizes native NSH Desktop preferences (`SyncPreferences`), shortcuts (`SyncShortcuts`),
 * focus/caret restoration (`FocusWebSurface`), and `WebSurfaceReady` over `sigo.desktop_bridge.v1`.
 *
 * Mounted in `RootLayout` exclusively when running inside an NSH `sigo.webview` (`host: "desktop"`).
 */
export function DesktopHostBridgeSync() {
  const desktopHost = useDesktopHost();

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

    desktopHost.notifyWebSurfaceReady(pageRouteOr("/"), 1);

    return () => {
      offPrefs();
      offShortcuts();
      offFocus();
      stopAppearance();
    };
  }, [desktopHost]);

  return null;
}
