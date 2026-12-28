// What a Review, a failed Question and the changes left after Accept have in common (ReviewCard and BotDecisionCard boards).
import type { AskingBotView, SettledLine, TaskComputerView } from "@sigo/bots/contract";
import { ChevronRight, Ellipsis, X } from "lucide-react";
import { useEffect, useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";

import { BotAvatar } from "./bot-avatar.tsx";
import { cn } from "./lib/utils.ts";

/** Where the card is shown. A chat already says who asks and where (rule A1). */
export type DecisionCardPlace =
  | { readonly kind: "chat"; readonly onOpenTerminal?: (() => void) | undefined }
  | NeedsYouPlace;

/** Over the page, from its row under `Needs you` in `Agents`. */
export interface NeedsYouPlace {
  readonly kind: "needsYou";
  readonly bot: AskingBotView | undefined;
  readonly computer: TaskComputerView;
  readonly onOpenChat: () => void;
  /** Shows the words of the Task, which can be changed there. */
  readonly onOpenDetails?: (() => void) | undefined;
  readonly onClose: () => void;
}

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

export function DecisionCardSurface({
  over = false,
  className,
  ...props
}: ComponentProps<"section"> & {
  /** It stands over a page instead of in a chat. */
  readonly over?: boolean | undefined;
}) {
  return (
    <section
      className={cn(
        "group/card box-border flex w-full max-w-170 flex-col rounded-panel bg-surface-popover px-5.5 pt-4.5 pb-4 text-body leading-5 text-fg outline-none focus:ring-2 focus:ring-line-focus",
        over ? "shadow-overlay ring-[0.5px] ring-line" : "shadow-composer",
        className,
      )}
      {...props}
    />
  );
}

const HEAD_BUTTON = cn(
  "-my-1 -mr-2 grid size-7 flex-none cursor-pointer place-items-center rounded-row border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-regular hover:text-fg",
  FOCUS,
);

export function CardClose({ onClose }: { readonly onClose: () => void }) {
  return (
    <button type="button" aria-label="Close" onClick={onClose} className={HEAD_BUTTON}>
      <X aria-hidden="true" className="size-3.5" />
    </button>
  );
}

/** Who asks when that is not already on the screen, what it is, and since when. */
export function CardHeader({
  place,
  mark,
  what,
  waiting,
}: {
  readonly place: DecisionCardPlace;
  /** A word in color before the rest, such as `Failed`. */
  readonly mark?: ReactNode;
  readonly what: string | undefined;
  readonly waiting: string;
}) {
  const away = place.kind === "needsYou" ? place : undefined;
  return (
    <header data-slot="decision-card-header" className="flex items-center gap-2.5 text-fg-subtle">
      {away?.bot && (
        <>
          <BotAvatar
            seed={away.bot.avatar.seed}
            tone={away.bot.avatar.tone}
            aria-hidden="true"
            className="flex-none"
          />
          <span className="-mr-0.5 flex-none font-semibold text-fg">{away.bot.name}</span>
        </>
      )}
      {mark}
      <span className="min-w-0 flex-1 truncate">{what}</span>
      <span className="flex-none text-label tabular-nums">{waiting}</span>
      {away?.onOpenDetails && (
        <button
          type="button"
          aria-label="Details of this Task"
          onClick={away.onOpenDetails}
          className={HEAD_BUTTON}
        >
          <Ellipsis aria-hidden="true" className="size-4" />
        </button>
      )}
      {away && <CardClose onClose={away.onClose} />}
    </header>
  );
}

export function CardTitle({ children }: { readonly children: ReactNode }) {
  return (
    <h3 className="m-0 mt-3 mb-1 text-title-lg leading-6.5 font-semibold text-pretty wrap-anywhere">
      {children}
    </h3>
  );
}

/** Running text. `raw` keeps the lines of an agent or a tool, which is never read as Markdown. */
export function CardText({
  raw = false,
  children,
}: {
  readonly raw?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <p
      className={cn(
        "m-0 max-w-[62ch] text-body-lg leading-5.25 text-pretty wrap-anywhere text-fg-muted",
        raw && "whitespace-pre-wrap",
      )}
    >
      {children}
    </p>
  );
}

/** What a list above does not show. */
export function CardMissing({ lines }: { readonly lines: readonly string[] }) {
  return (
    <ul aria-label="Not shown" className="m-0 mt-1 list-none p-0 text-fg-muted">
      {lines.map((line) => (
        <li key={line} className="wrap-anywhere">
          {line}
        </li>
      ))}
    </ul>
  );
}

/** Something about the whole card that stops the answer. It is announced. */
export function CardBlock({
  title,
  text,
  children,
}: {
  readonly title: string;
  readonly text: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="mt-3.5 rounded-card bg-fill-faint px-3.5 py-3 text-fg">
      <div role="status">
        <p className="m-0 text-body-lg leading-5.25 font-semibold text-fg">{title}</p>
        <p className="m-0 mt-0.5 text-pretty text-fg-muted">{text}</p>
      </div>
      {children}
    </div>
  );
}

export function CardProblem({ children }: { readonly children: ReactNode }) {
  return (
    <p role="status" className="m-0 mt-3 text-danger">
      {children}
    </p>
  );
}

/** What has to happen somewhere else before the card goes on. */
export function CardWaits({ children }: { readonly children: ReactNode }) {
  return (
    <p role="status" className="m-0 mt-3.5 text-fg-muted">
      {children}
    </p>
  );
}

/** What the button does, before it is pressed. */
export function CardEffect({ children }: { readonly children: ReactNode }) {
  return <p className="m-0 mt-3 text-label text-fg-subtle">{children}</p>;
}

/** Words that go with the answer, in the card and next to what they are about. */
export function CardNote({
  label,
  value,
  readOnly,
  onChange,
  onSend,
  onCancel,
}: {
  readonly label: string;
  readonly value: string;
  readonly readOnly: boolean;
  readonly onChange: (value: string) => void;
  readonly onSend: () => void;
  readonly onCancel: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // A press opened it to be written in.
  useEffect(() => field.current?.focus(), []);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!event.repeat) onSend();
    } else if (event.key === "Escape") {
      // Leaves the words, not the page the card stands over.
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  }

  return (
    <label className="mt-4 flex flex-col gap-1.5 text-label font-medium text-fg-muted">
      {label}
      <textarea
        ref={field}
        rows={2}
        value={value}
        readOnly={readOnly}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="box-border field-sizing-content max-h-60 min-h-16 w-full resize-none rounded-row border-0 bg-fill-faint px-3 py-2.5 text-body-lg leading-5.25 font-normal text-fg outline-none focus:ring-2 focus:ring-line-focus"
      />
    </label>
  );
}

export function CardFooter({ children }: { readonly children: ReactNode }) {
  return <footer className="flex flex-wrap items-center gap-2 pt-4.5">{children}</footer>;
}

export function CardActions({ children }: { readonly children: ReactNode }) {
  return (
    <span role="group" aria-label="Actions" className="flex flex-wrap gap-2">
      {children}
    </span>
  );
}

const TONE = {
  main: "bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90",
  second: "bg-fill-regular text-fg hover:bg-fill-strong",
  plain: "bg-transparent text-fg-muted hover:bg-fill-regular hover:text-fg",
  danger: "bg-danger text-fg-on-danger hover:bg-danger/90",
} as const;

export function CardButton({
  tone,
  shortcut,
  children,
  ...props
}: Omit<ComponentProps<"button">, "className" | "type"> & {
  readonly tone: keyof typeof TONE;
  /** `card`: works, and shows, while the card has the focus. `field`: works in the field of the card. */
  readonly shortcut?: "card" | "field" | undefined;
}) {
  return (
    <button
      type="button"
      aria-keyshortcuts={shortcut && "Meta+Enter"}
      className={cn(
        "flex h-8 flex-none cursor-pointer items-center gap-2 rounded-capsule border-0 px-3.5 text-body font-medium whitespace-nowrap disabled:cursor-default disabled:bg-fill-regular disabled:text-fg-disabled",
        TONE[tone],
        FOCUS,
      )}
      {...props}
    >
      {children}
      {shortcut && (
        <span
          aria-hidden="true"
          className={cn(
            "text-label opacity-60",
            shortcut === "card" && "hidden group-focus/card:inline",
          )}
        >
          {"\u2318\u23ce"}
        </span>
      )}
    </button>
  );
}

/** A small button inside the card, next to what it is about. */
export function CardSmallButton({ className, ...props }: Omit<ComponentProps<"button">, "type">) {
  return (
    <button
      type="button"
      className={cn(
        "h-7 flex-none cursor-pointer self-start rounded-capsule border-0 bg-fill-regular px-3 text-label font-medium whitespace-nowrap text-fg hover:bg-fill-strong disabled:cursor-default disabled:text-fg-disabled",
        FOCUS,
        className,
      )}
      {...props}
    />
  );
}

/** The way to where the work is; never an answer, so it is plain text. */
export function CardWayOut({ place }: { readonly place: DecisionCardPlace }) {
  const away = place.kind === "needsYou";
  const open = away ? place.bot && place.onOpenChat : place.onOpenTerminal;
  if (!open) return null;
  return <CardQuietButton onClick={open}>{away ? "Open chat" : "Open terminal"}</CardQuietButton>;
}

/** Plain text at the end of the card, beside its buttons. */
export function CardQuietButton(props: Omit<ComponentProps<"button">, "className" | "type">) {
  return (
    <button
      type="button"
      className={cn(
        "-mr-2.5 ml-auto h-7.5 flex-none cursor-pointer rounded-row border-0 bg-transparent px-2.5 text-body whitespace-nowrap text-fg-subtle hover:bg-fill-regular hover:text-fg disabled:cursor-default disabled:text-fg-disabled",
        FOCUS,
      )}
      {...props}
    />
  );
}

/** Settled: one line in the conversation. It opens the card again, without its buttons. */
export function SettledLineButton({
  line,
  title,
  expanded,
  onToggle,
}: {
  readonly line: SettledLine;
  readonly title: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className={cn(
        "box-border flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent p-0 text-left text-body leading-5 text-fg-subtle hover:bg-fill-regular hover:text-fg",
        FOCUS,
      )}
    >
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="flex-none font-medium text-fg-muted">{line.result}</span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="flex-none text-label">{line.note}</span>
      </span>
      <ChevronRight
        aria-hidden="true"
        className={cn("size-3 flex-none transition-transform", expanded && "rotate-90")}
      />
    </button>
  );
}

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
