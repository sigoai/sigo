import type { ImplementationSource } from "./conformance.ts";
import { DESIGN_SHOTS_ENV, storeSource } from "./design-shots.ts";

/**
 * Implementation screenshots for native macOS Desktop fixtures (`desktop-native:`):
 * - Component state matrices (`desktop-native:<path>.fixture.tsx`) captured via
 *   `nsh test --target macos` using `app.window(id).screenshot()`.
 * - Full-window / region captures (`desktop-native:<spec>#<title>`) captured from the packaged
 *   `Sigo.app` automation build via `sigo.automation.v1` (`window.setSize` + `window.screenshot`).
 *
 * Both capture paths record PNGs into the design shot store (`SIGO_DESIGN_SHOTS`).
 */
export function desktopNativeSource(dir: string, label = dir): ImplementationSource {
  return storeSource(dir, { kind: "desktop-native" }, ({ fixture }) => {
    if (fixture.kind === "desktop-native" && fixture.mode === "fixture") {
      return `No desktop-native fixture screenshot recorded for this state: run nsh test --target macos on ${fixture.path} with ${DESIGN_SHOTS_ENV}=${label}`;
    }
    const where =
      fixture.kind === "desktop-native" && fixture.mode === "automation"
        ? ` in "${fixture.title}" (${fixture.spec})`
        : "";
    return `No desktop-native screenshot recorded for this state: capture via sigo.automation.v1 window.screenshot${where} with ${DESIGN_SHOTS_ENV}=${label}`;
  });
}
