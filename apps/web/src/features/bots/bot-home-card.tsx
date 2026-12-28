import { formatBotRelativeTime } from "@sigo/bots/contract";
import { ChevronLeft } from "lucide-react";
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
  RailScrollArea,
  Skeleton,
  cn,
} from "../../ui/index.ts";

/** "2h ago", or "just now". */
export function formatAgo(timestampMs: number, nowMs: number): string {
  const ago = formatBotRelativeTime(timestampMs, nowMs);
  return ago === "just now" ? ago : `${ago} ago`;
}

/** The title of a page over a tab, with an optional marker beside it. */
export const BOT_HOME_BAR_TITLE_CLASS =
  "m-0 flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden pl-0.5 text-body font-semibold whitespace-nowrap text-fg";

/** Buttons at the end of a form in Bot home. */
export const BOT_HOME_FORM_ACTIONS_CLASS = "flex justify-end gap-2";

/** "Unsaved", while the draft differs from what is saved. */
export function BotHomeUnsavedMarker() {
  return (
    <span
      data-slot="bot-home-unsaved"
      className="inline-flex flex-none items-center gap-1.25 text-label font-normal text-fg-muted"
    >
      <span aria-hidden="true" className="size-1.25 rounded-capsule bg-current" />
      Unsaved
    </span>
  );
}

/** Asks before unsaved text is thrown away. */
export function BotHomeDiscardDialog({
  open,
  onOpenChange,
  subject,
  onDiscard,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** What the dialog names ("Rules", "/release-notes"). */
  readonly subject: string;
  readonly onDiscard: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-slot="discard-changes-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Discard changes to {subject}?</AlertDialogTitle>
          <AlertDialogDescription>Your edits haven&apos;t been saved.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDiscard}>
            Discard
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * The title row of a page over a tab: the way back, then the title and its actions. A page whose
 * draft goes away with it asks first.
 */
export function BotHomeCardBar({
  to = "Materials",
  onBack,
  discard,
  children,
}: {
  /** The tab under the page. */
  readonly to?: "Materials" | "Settings";
  readonly onBack: () => void;
  /** What unsaved text would be lost on the way back; undefined when nothing is. */
  readonly discard?: string | undefined;
  readonly children: ReactNode;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <div data-slot="bot-home-card-bar" className="bot-home-bar">
      <button
        type="button"
        aria-label={`Back to ${to}`}
        title={`Back to ${to}`}
        onClick={() => (discard === undefined ? onBack() : setConfirmOpen(true))}
        className="right-rail-icon-btn"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
      </button>
      {children}
      <BotHomeDiscardDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        subject={discard ?? ""}
        onDiscard={onBack}
      />
    </div>
  );
}

/** The one scroller below the title row of Bot home. */
export function BotHomeCardBody({
  className,
  children,
}: {
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <RailScrollArea
      className="bot-home-scroll"
      viewportProps={{ "data-slot": "bot-home-scroll" }}
      contentClassName={cn("flex min-h-full flex-col pt-1.5 pb-4 pl-2", className)}
    >
      {children}
    </RailScrollArea>
  );
}

/** Bot home while another Bot is loaded, in the shape of its rows. */
export function BotHomeSkeleton() {
  return (
    <div data-slot="bot-home-skeleton" aria-busy="true" className="flex min-h-0 flex-1 flex-col">
      <div className="bot-home-bar">
        <Skeleton className="ml-2 h-3 w-10 rounded-capsule" />
        <Skeleton className="ml-4 h-3 w-14 rounded-capsule" />
        <Skeleton className="ml-4 h-3 w-12 rounded-capsule" />
      </div>
      <div className="flex flex-col gap-5 px-4 pt-3">
        <Skeleton className="h-3 w-20 rounded-capsule" />
        <Skeleton className="h-3 w-4/5 rounded-capsule" />
        <Skeleton className="h-3 w-3/5 rounded-capsule" />
        <Skeleton className="h-3 w-2/3 rounded-capsule" />
      </div>
    </div>
  );
}

export function BotDeleteDialog({
  botName,
  open,
  deleting,
  onOpenChange,
  onDelete,
}: {
  readonly botName: string;
  readonly open: boolean;
  readonly deleting: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDelete: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {botName}?</AlertDialogTitle>
          <AlertDialogDescription>
            Its Tasks are assigned to you. Work in progress continues. This permanently removes
            {botName}, its conversation history, SOUL.md, and MEMORY.md from this computer.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={deleting}
            onClick={() => {
              onOpenChange(false);
              onDelete();
            }}
          >
            Delete Bot
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
