export type RelativeElapsed =
  | { readonly kind: "just-now" }
  | { readonly kind: "minutes"; readonly count: number }
  | { readonly kind: "hours"; readonly count: number };

/** Structured relative elapsed time so callers branch on numeric thresholds instead of formatted strings. */
export function relativeElapsed(since: number | null, now: number): RelativeElapsed | null {
  if (since === null) return null;
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return { kind: "just-now" };
  if (minutes < 60) return { kind: "minutes", count: minutes };
  return { kind: "hours", count: Math.floor(minutes / 60) };
}

/** Duration shown in "Waiting for reply · N min"; under one minute is "just now", >=1h uses hours. */
export function waitedLabel(since: number | null, now: number): string {
  const span = relativeElapsed(since, now);
  if (!span) return "";
  if (span.kind === "just-now") return "just now";
  if (span.kind === "minutes") return `${span.count} min`;
  return `${span.count} hr`;
}
