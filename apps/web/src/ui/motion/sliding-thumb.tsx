import { CAPSULE_RADIUS } from "@sigo/design-tokens";
import { LayoutGroup } from "motion/react";
import * as m from "motion/react-m";
import { createContext, use, useId, type ReactNode } from "react";

import { cn } from "../lib/utils.ts";
import { transitions } from "./presets.ts";

const SlidingThumbContext = createContext<string | undefined>(undefined);

/**
 * Scopes a shared `layoutId` sliding capsule thumb to one tab bar or segmented control instance.
 * Isolates sibling controls, hidden scenes, and Space switches so thumbs never animate across unrelated groups.
 */
export function SlidingThumbGroup({ children, id }: { children: ReactNode; id?: string }) {
  const generatedId = useId();
  const groupId = id ?? generatedId;
  return (
    <LayoutGroup id={groupId}>
      <SlidingThumbContext value={groupId}>{children}</SlidingThumbContext>
    </LayoutGroup>
  );
}

/**
 * Shared-element capsule selection indicator (ADR-0010, decision 0059).
 *
 * - Renders flat `fill-segment-on` with no shadow behind the active item's foreground (`z-0` inside an `isolate` track).
 * - Sets inline `borderRadius: CAPSULE_RADIUS` so Motion's projection scale-corrector preserves circular capsule ends while width animates.
 * - Defaults `layoutDependency` to `false` so unrelated ancestor re-renders (such as sidebar CSS transitions or status updates)
 *   do not trigger spurious FLIP animations while keeping `layoutId` handoffs active when selection moves between items.
 *   Pass a changing value (for example, item index) when the same mounted item should also animate across reorders.
 */
export function SlidingThumb({
  className,
  layoutDependency = false,
}: {
  className?: string;
  layoutDependency?: unknown;
}) {
  const layoutId = use(SlidingThumbContext);
  if (!layoutId) {
    throw new Error("SlidingThumb must be rendered inside a SlidingThumbGroup.");
  }
  return (
    <m.span
      aria-hidden="true"
      data-slot="segment-thumb"
      layoutId={layoutId}
      layoutDependency={layoutDependency}
      transition={transitions.spring}
      style={{ borderRadius: CAPSULE_RADIUS }}
      className={cn(
        "pointer-events-none absolute inset-0 z-0 rounded-capsule bg-fill-segment-on",
        className,
      )}
    />
  );
}
