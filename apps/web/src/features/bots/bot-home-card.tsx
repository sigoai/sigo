import { formatBotRelativeTime } from "@sigo/bots/contract";
import { ChevronLeft, X } from "lucide-react";
import { createContext, use, useState, type KeyboardEvent, type ReactNode } from "react";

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
import { BotConversationUnreadMark } from "./bot-conversation-unread-mark.tsx";
import { BOT_HOME_TABS, BOT_HOME_TITLES, type BotHomeTab } from "./bot-home-view.ts";

/** Closes Bot home, from the title row of any of its pages. */
export const CloseBotHomeContext = createContext<() => void>(() => undefined);

/** "2h ago", or "just now". */
export function formatAgo(timestampMs: number, nowMs: number): string {
  const ago = formatBotRelativeTime(timestampMs, nowMs);
  return ago === "just now" ? ago : `${ago} ago`;
}

/** The title of a page, with an optional marker beside it. */
export const BOT_HOME_BAR_TITLE_CLASS =
  "m-0 flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden pl-2 text-body font-semibold whitespace-nowrap text-fg [button+&]:pl-0.5";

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
 * The title row of Bot home: the way back to the page that this one was opened from, the title with its actions, and
 * Close. A page whose draft goes away with it asks first.
 */
export function BotHomeCardBar({
  to,
  onBack,
  discard,
  children,
}: {
  /** What the way back leads to. The tabs themselves have none. */
  readonly to?: string | undefined;
  readonly onBack?: (() => void) | undefined;
  /** What unsaved text would be lost on the way back; undefined when nothing is. */
  readonly discard?: string | undefined;
  readonly children: ReactNode;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const close = use(CloseBotHomeContext);
  return (
    <div data-slot="bot-home-card-bar" className="bot-home-bar">
      {onBack && (
        <button
          type="button"
          aria-label={`Back to ${to}`}
          onClick={() => (discard === undefined ? onBack() : setConfirmOpen(true))}
          className="right-rail-icon-btn"
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
        </button>
      )}
      {children}
      <button type="button" aria-label="Close" onClick={close} className="right-rail-icon-btn">
        <X aria-hidden="true" className="size-3.5" />
      </button>
      {onBack && (
        <BotHomeDiscardDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          subject={discard ?? ""}
          onDiscard={onBack}
        />
      )}
    </div>
  );
}

/** A page of rows behind a row, with what adds to it in the title row. */
export function BotHomePage({
  title,
  to,
  onBack,
  action,
  children,
}: {
  readonly title: string;
  readonly to: string;
  readonly onBack: () => void;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <>
      <BotHomeCardBar to={to} onBack={onBack}>
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>{title}</h2>
        {action}
      </BotHomeCardBar>
      <BotHomeCardBody className="gap-5.5">{children}</BotHomeCardBody>
    </>
  );
}

/** Shows another tab of Bot home. */
export const OpenBotHomeTabContext = createContext<(tab: BotHomeTab) => void>(() => undefined);

/** How many conversations other than the open one were answered and not opened since. */
export const BotHomeNotReadContext = createContext(0);

/** The first page of a tab, with all of them at the top (decision 0255). */
export function BotHomeTabPage({
  tab,
  bodyClassName = "gap-5.5",
  children,
}: {
  readonly tab: BotHomeTab;
  readonly bodyClassName?: string | undefined;
  readonly children: ReactNode;
}) {
  const open = use(OpenBotHomeTabContext);
  const notRead = use(BotHomeNotReadContext);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const at = (BOT_HOME_TABS.indexOf(tab) + step + BOT_HOME_TABS.length) % BOT_HOME_TABS.length;
    const next = BOT_HOME_TABS[at];
    if (next) open(next);
  }

  return (
    <>
      <BotHomeCardBar>
        <div
          role="tablist"
          aria-label="Bot home"
          onKeyDown={onKeyDown}
          className="flex min-w-0 flex-1 gap-0.5"
        >
          {BOT_HOME_TABS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              data-slot={`bot-${id}-tab`}
              aria-label={
                id === "conversations" && notRead > 0
                  ? `${BOT_HOME_TITLES[id]}, ${notRead} not read`
                  : undefined
              }
              aria-selected={id === tab}
              tabIndex={id === tab ? 0 : -1}
              onClick={() => open(id)}
              className={cn(
                "flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-row border-0 px-1.5 text-body font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
                id === tab
                  ? "bg-fill-selected text-fg"
                  : "bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg",
              )}
            >
              <span className="truncate">{BOT_HOME_TITLES[id]}</span>
              <BotConversationUnreadMark unread={id === "conversations" && notRead > 0} />
            </button>
          ))}
        </div>
      </BotHomeCardBar>
      <div
        role="tabpanel"
        aria-label={BOT_HOME_TITLES[tab]}
        className="flex min-h-0 flex-1 flex-col"
      >
        <BotHomeCardBody className={bodyClassName}>{children}</BotHomeCardBody>
      </div>
    </>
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
