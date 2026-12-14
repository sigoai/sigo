// Resolves steady-state and `key-to-pixel` display targets from connected displays.
import type { ConnectedDisplayInfo, RefreshPlan, RefreshTarget } from "./schema.ts";

function matchesHzBand(displayHz: number, targetHz: number): boolean {
  return Math.abs(displayHz - targetHz) <= 6;
}

/**
 * Pick the 2x Retina primary display for steady-state 94-pane measurement and resolve `key-to-pixel`
 * refresh targets across multi-display (`120Hz` + `60Hz`) or single-display (`--hz <rate>`) hosts.
 */
export function resolveRefreshTargets(
  displays: readonly ConnectedDisplayInfo[],
  hzSpec: "auto" | readonly number[],
): RefreshPlan {
  const first = displays[0];
  if (!first) {
    throw new Error("No connected displays reported by macOS display probe.");
  }
  const retinaDisplay =
    displays.find((d) => d.scaleFactor >= 2 && d.refreshHz >= 115) ??
    displays.find((d) => d.scaleFactor >= 2) ??
    first;

  if (hzSpec === "auto") {
    const candidates: RefreshTarget[] = [];
    for (const targetHz of [120, 60] as const) {
      const match = displays.find((d) => matchesHzBand(d.refreshHz, targetHz));
      if (match) {
        candidates.push({ requestedHz: targetHz, display: match, matched: true });
      }
    }
    if (candidates.length === 0) {
      candidates.push({
        requestedHz: retinaDisplay.refreshHz,
        display: retinaDisplay,
        matched: true,
      });
    }
    return { retinaDisplay, k2pTargets: candidates };
  }

  const k2pTargets: RefreshTarget[] = hzSpec.map((requestedHz) => {
    const match = displays.find((d) => matchesHzBand(d.refreshHz, requestedHz));
    if (match) {
      return { requestedHz, display: match, matched: true };
    }
    return { requestedHz, display: retinaDisplay, matched: false };
  });

  return { retinaDisplay, k2pTargets };
}
