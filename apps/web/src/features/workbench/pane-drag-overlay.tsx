import { AgentMark } from "../../ui/index.ts";
import { AnimatePresence, m, transitions, useReducedMotion } from "../../ui/motion/index.ts";
import { dropZoneLabel } from "./pane-drop-zone.ts";
import type { ActivePaneDrag } from "./use-pane-drag.ts";

/** Offset from the pointer hotspot to the ghost capsule so it stays clear of the cursor tip. */
const GHOST_OFFSET_X = 12;
const GHOST_OFFSET_Y = 12;

/**
 * Motion transition for the drop-zone overlay (Decision 0082):
 * `snappy` spring for layout morphing + `fast` (`standard` easing, 150ms) for opacity;
 * under reduced motion, cross-fades opacity only at `fast`.
 */
export function dropZoneTransition(reducedMotion: boolean) {
  return reducedMotion
    ? transitions.fast
    : { layout: transitions.spring, opacity: transitions.fast };
}

/**
 * Drop-zone overlay and zero-lag ghost capsule for pane drag-to-rearrange (Decision 0082, PaneCard board).
 * Sits above the single canvas (`z-index: 5` for drop zone, `z-index: 6` for ghost) and never intercepts pointer events.
 * Morphs between drop zones via GPU-composited layout projection (`snappy` spring), or cross-fades opacity at `fast`
 * under reduced motion.
 */
export function PaneDragOverlay({ active }: { readonly active: ActivePaneDrag | null }) {
  const reducedMotion = useReducedMotion() ?? false;
  const zone = active?.zone ?? null;
  const overlayRect = active?.overlayRect ?? null;
  const isOuter = zone?.paneId === "root";
  const zoneKey = zone ? `${zone.paneId}:${zone.zone}` : "";
  const layoutKey =
    zone && overlayRect
      ? `${zoneKey}:${overlayRect.x}:${overlayRect.y}:${overlayRect.width}:${overlayRect.height}`
      : "";

  return (
    <>
      <AnimatePresence>
        {zone && overlayRect && (
          <m.div
            key={reducedMotion ? zoneKey : "pane-drop-zone"}
            layout={!reducedMotion}
            layoutDependency={layoutKey}
            role="region"
            aria-label={dropZoneLabel(zone)}
            data-slot="pane-drop-zone"
            data-zone={zone.zone}
            data-outer={isOuter ? zone.zone : undefined}
            className="pane-drop-zone"
            style={{
              left: overlayRect.x,
              top: overlayRect.y,
              width: overlayRect.width,
              height: overlayRect.height,
            }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={dropZoneTransition(reducedMotion)}
          >
            {zone.zone === "center" && (
              <m.span
                layout={reducedMotion ? false : "position"}
                className="grid place-items-center"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={transitions.fast}
              >
                <svg
                  width={28}
                  height={28}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="text-accent"
                >
                  <path d="M4 8h13M13.5 4.5 17 8l-3.5 3.5M20 16H7M10.5 12.5 7 16l3.5 3.5" />
                </svg>
              </m.span>
            )}
          </m.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {active && (
          <m.div
            key="pane-drag-ghost"
            role="img"
            aria-label={active.title}
            data-slot="pane-drag-ghost"
            className="pane-drag-ghost"
            style={{
              x: active.pointer.x + GHOST_OFFSET_X,
              y: active.pointer.y + GHOST_OFFSET_Y,
            }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={transitions.fast}
          >
            {active.icon ?? <AgentMark agent={active.agent} aria-hidden="true" />}
            <span className="min-w-0 truncate">{active.title}</span>
          </m.div>
        )}
      </AnimatePresence>
    </>
  );
}
