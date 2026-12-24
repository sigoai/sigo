import type { ControlRecord } from "@sigo/terminals/contract";

/** The other device or computer in control, as the page names it. */
export function holderName(record: ControlRecord): string | undefined {
  if (record.owner !== "other") return undefined;
  return record.holder.kind === "computer"
    ? "This computer"
    : (record.holder.name ?? "Another device");
}
