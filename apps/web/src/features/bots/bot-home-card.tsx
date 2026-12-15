import { formatBotRelativeTime } from "@sigo/bots/contract";
import { ArrowLeft } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  cn,
  thinScrollPointer,
} from "../../ui/index.ts";

/** "2h ago", or "just now" (Materials row copy, decision 0139). */
export function formatAgo(timestampMs: number, nowMs: number): string {
  const ago = formatBotRelativeTime(timestampMs, nowMs);
  return ago === "just now" ? ago : `${ago} ago`;
}

/** Title in a Bot home card bar: 13px semibold, with an optional file name or marker beside it. */
export const BOT_HOME_BAR_TITLE_CLASS =
  "m-0 flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden text-body font-semibold whitespace-nowrap text-fg";

/** File name beside a title (`SOUL.md`): 11px mono `fg-subtle`. */
export const BOT_HOME_FILE_TAG_CLASS = "font-mono text-caption font-normal text-fg-muted";

/**
 * A sub-view's primary action in the card bar (Save, Import, Fork to edit; decision 0139): a 28px
 * capsule that stays disabled until there is something to save; focus draws a 2px `line-focus` ring
 * with a 2px `surface-card` gap.
 */
export const BOT_HOME_BAR_ACTION_CLASS =
  "h-7 px-3 text-body focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card";

/**
 * Full-bleed row of a Materials inset group (decision 0139): hover fills `fill-hover`, and keyboard
 * focus draws an inset 2px `line-focus` ring that takes the group's corner radius on the first and
 * last row, so the group's clip never cuts it. Pair with `INSET_GROUP_DIVIDER_CLASS` after the first.
 */
export const BOT_HOME_GROUP_ROW_CLASS =
  "flex min-h-12 w-full items-center gap-2.5 px-3 py-1.75 text-left text-fg transition-colors outline-none first:rounded-t-card last:rounded-b-card hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset";

/** "Unsaved" marker after a bar title while the draft differs from what is saved. */
export function BotHomeUnsavedMarker() {
  return (
    <span
      data-slot="bot-home-unsaved"
      className="inline-flex items-center gap-1.25 self-center font-sans text-label font-normal text-fg-muted"
    >
      <span aria-hidden="true" className="size-1.25 rounded-capsule bg-current" />
      Unsaved
    </span>
  );
}

/**
 * 44px card bar of a Bot home sub-view: Back, then the title and actions passed as children. With
 * unsaved changes Back asks before discarding them (decision 0139).
 */
export function BotHomeCardBar({
  backLabel,
  onBack,
  dirty = false,
  discardSubject,
  children,
}: {
  readonly backLabel: string;
  readonly onBack: () => void;
  readonly dirty?: boolean | undefined;
  /** What the discard dialog names ("Rules", "/release-notes"). */
  readonly discardSubject?: string | undefined;
  readonly children: ReactNode;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <div data-slot="bot-home-card-bar" className="bot-home-card-bar">
      <button
        type="button"
        aria-label={backLabel}
        onClick={() => (dirty ? setConfirmOpen(true) : onBack())}
        className="right-rail-icon-btn"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
      </button>
      {children}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent data-slot="discard-changes-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes to {discardSubject}?</AlertDialogTitle>
            <AlertDialogDescription>Your edits haven&apos;t been saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={onBack}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * Thin-scroll body of the Bot home card. A 6px thumb sits at the card edge; the stable 10px gutter
 * plus 2px makes the right inset 12px like the left.
 */
export function BotHomeCardBody({
  className,
  children,
}: {
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div
      {...thinScrollPointer}
      data-slot="bot-home-scroll"
      className={cn(
        "thin-scroll flex min-h-0 flex-1 [scrollbar-gutter:stable] flex-col overflow-x-hidden overflow-y-auto pt-1 pr-0.5 pb-4 pl-3",
        className,
      )}
    >
      {children}
    </div>
  );
}
