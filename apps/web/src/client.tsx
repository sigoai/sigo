import { StartClient } from "@tanstack/react-start/client";
import { startTransition } from "react";
import { hydrateRoot } from "react-dom/client";

import { readDesktopBridge } from "./features/desktop/desktop-workbench.ts";
import { startDevHud } from "./features/dev-hud/dev-hud-runtime.ts";
import { redeemLocalToken } from "./features/environment/local-session.ts";
import { startAppearance } from "./features/settings/appearance.ts";
import { startFontWarmup } from "./features/workbench/font-warmup.ts";
import { startShortcuts } from "./features/workbench/shortcuts.ts";
import { startMotionActivity } from "./ui/lib/motion-activity.ts";

const desktop = readDesktopBridge();
// Apply theme and density to the root element first so the initial paint uses the user's preferences.
startAppearance();
// Desktop windows without a system title bar: styles use this flag to reserve the window-control corner and define the drag region.
if (desktop && desktop.titleBar !== "native")
  document.documentElement.dataset.titlebar = desktop.titleBar;
const fullScreen = desktop?.titleBar === "inset" ? desktop.windowControls?.fullScreen : undefined;
if (fullScreen) {
  const root = document.documentElement;
  let receivedChange = false;
  const apply = (value: unknown) => {
    if (typeof value === "boolean") root.toggleAttribute("data-window-full-screen", value);
  };
  fullScreen.onChange((value) => {
    if (typeof value !== "boolean") return;
    receivedChange = true;
    apply(value);
  });
  // Prefer the latest native event if the initial state reply arrives after it.
  void fullScreen
    .state()
    .then((value) => {
      if (!receivedChange) apply(value);
    })
    .catch(() => undefined);
}
// Unified shortcut layer: the whole page listens once for keys, and components attach handlers via useShortcut.
startShortcuts(desktop);
// Pause decorative CSS motion (In progress status ping) while the window is unfocused or hidden (ADR-0049).
startMotionActivity();
// Dev HUD overlay (keystroke latency tracking, long frames): enabled only when `localStorage["sigo:dev-hud"] = "1"`, off by default.
startDevHud();

// Local workbench: exchange the one-time token in the URL for a cookie and strip it from the address bar before starting the router (so guards and the first request already carry the cookie).
await redeemLocalToken();

startTransition(() => {
  hydrateRoot(document, <StartClient />);
});
// CJK glyph warmup (SIGO-290): pre-populate fallback fonts and shaping caches while idle so switching to a pane with a CJK status bar avoids paying that cost on click.
startFontWarmup();
