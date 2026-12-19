import { StartClient } from "@tanstack/react-start/client";
import { startTransition } from "react";
import { hydrateRoot } from "react-dom/client";

import { startDevHud } from "./features/dev-hud/dev-hud-runtime.ts";
import { startShortcuts } from "./features/keyboard/shortcuts.ts";
import { startAppearance } from "./features/settings/appearance.ts";
import { startMotionActivity } from "./ui/lib/motion-activity.ts";

// Apply theme and density to the root element first so the initial paint uses the user's preferences.
startAppearance();
// Unified shortcut layer: the whole page listens once for keys, and components attach handlers via useShortcut.
startShortcuts();
// Pause decorative CSS motion (In progress status ping) while the window is unfocused or hidden (ADR-0049).
startMotionActivity();
// Dev HUD overlay (keystroke latency tracking, long frames): enabled only when `localStorage["sigo:dev-hud"] = "1"`, off by default.
startDevHud();

startTransition(() => {
  hydrateRoot(document, <StartClient />);
});
