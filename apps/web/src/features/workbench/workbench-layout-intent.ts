import type { LayoutIntent } from "@sigo/layout/contract";

/** Placement kind of a direct terminal creation intent (split or Tab), used for creation error copy. */
export function directCreateKind(intent: LayoutIntent | undefined): "split" | "tab" | undefined {
  if (intent?.kind !== "create-terminal") return undefined;
  if (intent.placement.kind === "split-current-directory") return "split";
  if (intent.placement.kind === "tab-current-directory") return "tab";
  return undefined;
}
