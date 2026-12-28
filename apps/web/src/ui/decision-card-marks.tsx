// Marks of the cards that ask the owner (decision 0220).
import type { KeyboardEvent } from "react";

import { cn } from "./lib/utils.ts";

/** Bones where the parts of a card will be. Each is a width, a height and the space above it. */
export function CardBones({
  label,
  bones,
}: {
  readonly label: string;
  readonly bones: readonly string[];
}) {
  return (
    <div role="status" aria-label={label}>
      {bones.map((bone, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- The bones never change or move.
        <span key={index} className={cn("block rounded-inner bg-fill-regular", bone)} />
      ))}
    </div>
  );
}

/** The marks of a verdict are neutral and differ in shape; red is for errors and for what needs you (rule A15). */
export function VerdictMark({
  verdict,
  className,
}: {
  readonly verdict: "met" | "not_met" | "not_verified";
  readonly className?: string | undefined;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      strokeLinecap={verdict === "not_verified" ? "butt" : "round"}
      strokeLinejoin="round"
      strokeWidth={2.4}
      aria-hidden="true"
      className={cn(
        "flex-none",
        verdict === "met"
          ? "stroke-status-done"
          : verdict === "not_met"
            ? "stroke-surface-popover"
            : "stroke-fg",
        className,
      )}
    >
      {verdict === "met" && <path d="M20 6 9 17l-5-5" />}
      {verdict === "not_met" && (
        <>
          <circle cx="12" cy="12" r="10" strokeWidth={0} className="fill-fg" />
          <path d="M8.5 8.5l7 7M15.5 8.5l-7 7" />
        </>
      )}
      {verdict === "not_verified" && <circle cx="12" cy="12" r="8.5" strokeDasharray="3.5 3.2" />}
    </svg>
  );
}

/** `⌘⏎` belongs to the card with the keyboard focus, not to a button or a field in it (rule A7). */
export function isCardShortcut(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    event.key === "Enter" &&
    (event.metaKey || event.ctrlKey) &&
    !event.repeat &&
    event.target === event.currentTarget
  );
}
