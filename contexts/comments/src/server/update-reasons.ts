import type { SubjectUpdate } from "../contract/updates.ts";

// Why an unread item makes somebody wait (ADR-0125), and which reason a row shows when there are several.

type WaitingReason = NonNullable<SubjectUpdate["waiting"]>["reason"];

export function reasonOf(item: {
  readonly mentions: number;
  readonly kind: "comment" | "status" | "owner" | "review";
}): WaitingReason | null {
  if (item.mentions === 1) return "mention";
  if (item.kind === "review") return "review";
  return item.kind === "owner" ? "assignment" : null;
}

/** A question comes first, then a decision, then what was given. Ordinary news displaces none of them. */
const REASON_RANK: Readonly<Record<WaitingReason, number>> = {
  mention: 3,
  review: 2,
  assignment: 1,
};

export function rankOf(reason: WaitingReason | null): number {
  return reason ? REASON_RANK[reason] : 0;
}
