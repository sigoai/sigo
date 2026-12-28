// What a Review, a failed Question and the changes left after Accept have in common (ReviewCard and BotDecisionCard boards).
import type { AskingBotView, SettledLine, TaskComputerView } from "@sigo/bots/contract";
import { ChevronRight, Ellipsis, X } from "lucide-react";
import { useEffect, useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";

import { AgentMark } from "./agent-mark.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { VerdictMark } from "./decision-card-marks.tsx";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

/** Where the card is shown. A chat already says who asks and where (rule A1). */
export type DecisionCardPlace =
  /** In the text of the conversation. */
  | { readonly kind: "chat" }
  /**
   * In the one card at the bottom of the conversation, above the message field (decision 0225). It has no frame of its
   * own, and no button for words: they go in the field below.
   */
  | {
      readonly kind: "bottom";
      /** The agent that asks. */
      readonly agent?: string | undefined;
      /** Only used where nothing but the terminal can answer. */
      readonly onOpenTerminal?: (() => void) | undefined;
    }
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
  place = "chat",
  className,
  ...props
}: ComponentProps<"section"> & {
  readonly place?: DecisionCardPlace["kind"] | undefined;
}) {
  return (
    <section
      // The parts below read it: a bare card is quieter.
      data-bare={place === "bottom" || undefined}
      className={cn(
        "group/card box-border flex w-full flex-col text-body leading-5 text-fg outline-none",
        place === "bottom"
          ? "min-w-0 px-4.5 pt-4 pb-3.5 focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
          : "max-w-170 rounded-panel bg-surface-popover px-5.5 pt-4.5 pb-4 focus:ring-2 focus:ring-line-focus",
        place === "chat" && "shadow-composer",
        place === "needsYou" && "shadow-overlay ring-[0.5px] ring-line",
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

/**
 * Who asks when that is not already on the screen, what it is, and since when. In a conversation only what is new there:
 * the Task or the service.
 */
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
  if (place.kind !== "needsYou")
    return (
      what && (
        <header
          data-slot="decision-card-header"
          className="mb-0.5 flex items-center gap-1.5 text-label text-fg-muted"
        >
          {place.kind === "bottom" && place.agent !== undefined ? (
            <AgentMark agent={place.agent} fallback="agent" size="sm" aria-hidden="true" />
          ) : (
            mark
          )}
          <span className="min-w-0 truncate">{what}</span>
        </header>
      )
    );
  return (
    <header
      data-slot="decision-card-header"
      className="mb-3 flex items-center gap-2.5 text-fg-subtle"
    >
      {place.bot && (
        <>
          <BotAvatar
            seed={place.bot.avatar.seed}
            tone={place.bot.avatar.tone}
            aria-hidden="true"
            className="flex-none"
          />
          <span className="-mr-0.5 flex-none font-semibold text-fg">{place.bot.name}</span>
        </>
      )}
      {mark}
      <span className="min-w-0 flex-1 truncate">{what}</span>
      <span className="flex-none text-label tabular-nums">{waiting}</span>
      {place.onOpenDetails && (
        <button
          type="button"
          aria-label="Details of this Task"
          onClick={place.onOpenDetails}
          className={HEAD_BUTTON}
        >
          <Ellipsis aria-hidden="true" className="size-4" />
        </button>
      )}
      <CardClose onClose={place.onClose} />
    </header>
  );
}

export function CardTitle({ children }: { readonly children: ReactNode }) {
  return (
    <h3 className="m-0 mb-1 text-title-lg leading-6.5 font-semibold text-pretty wrap-anywhere group-data-bare/card:mb-0 group-data-bare/card:text-body-xl group-data-bare/card:leading-5.5">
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
        "m-0 max-w-[62ch] text-body-lg leading-5.25 text-pretty wrap-anywhere text-fg-muted group-data-bare/card:mt-0.5 group-data-bare/card:max-w-none group-data-bare/card:text-body group-data-bare/card:leading-5",
        raw && "whitespace-pre-wrap",
      )}
    >
      {children}
    </p>
  );
}

/** The action, or the last words of a program, exactly as they are. */
export function CardCode({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <pre
      aria-label={label}
      role="group"
      {...thinScrollPointer}
      className={cn(CARD_CODE, "mt-3 group-data-bare/card:mt-2.5")}
    >
      {children}
    </pre>
  );
}

/** Raw text on its own ground; the bare card stays light. */
export const CARD_CODE =
  "thin-scroll m-0 max-h-60 overflow-auto rounded-row bg-surface-terminal px-3 py-2.25 font-mono text-label leading-4.5 wrap-anywhere whitespace-pre-wrap text-fg-terminal ring-[0.5px] ring-line-hair group-data-bare/card:bg-fill-faint group-data-bare/card:text-body group-data-bare/card:leading-5 group-data-bare/card:text-fg group-data-bare/card:ring-0";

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
        {...thinScrollPointer}
        className="thin-scroll box-border field-sizing-content max-h-60 min-h-16 w-full resize-none rounded-row border-0 bg-fill-faint px-3 py-2.5 text-body-lg leading-5.25 font-normal text-fg outline-none focus:ring-2 focus:ring-line-focus"
      />
    </label>
  );
}

/** What only leads elsewhere is at the left, and the answers at the right end. */
export function CardFooter({ children }: { readonly children: ReactNode }) {
  return (
    <footer className="flex flex-wrap items-center gap-2 pt-4.5 group-data-bare/card:pt-3">
      {children}
    </footer>
  );
}

/** The filled button comes last, at the right end, as in every dialog. */
export function CardActions({ children }: { readonly children: ReactNode }) {
  return (
    <span
      role="group"
      aria-label="Actions"
      className="-mr-1 ml-auto flex flex-wrap justify-end gap-2"
    >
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

/** From a page to the conversation; never an answer, so it is plain text. */
export function CardWayOut({ place }: { readonly place: DecisionCardPlace }) {
  const away = place.kind === "needsYou";
  const open = away
    ? place.bot && place.onOpenChat
    : place.kind === "bottom"
      ? place.onOpenTerminal
      : undefined;
  if (!open) return null;
  return <CardQuietButton onClick={open}>{away ? "Open chat" : "Open terminal"}</CardQuietButton>;
}

/** Plain text at the start of the footer, away from the answers. */
export function CardQuietButton(props: Omit<ComponentProps<"button">, "className" | "type">) {
  return (
    <button
      type="button"
      className={cn(
        "-ml-2.5 flex h-7.5 flex-none cursor-pointer items-center gap-1.25 rounded-row border-0 bg-transparent px-2.5 text-body whitespace-nowrap text-fg-muted hover:bg-fill-regular hover:text-fg disabled:cursor-default disabled:text-fg-disabled",
        FOCUS,
      )}
      {...props}
    />
  );
}

/**
 * Settled: one line in the conversation. It opens the card again, without its buttons. An answer comes before what was
 * asked; a result is named first, and how it ended stands at the right.
 */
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
      {line.done && <VerdictMark verdict="met" className="size-4" />}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        {line.note !== undefined && (
          <span className="max-w-1/2 flex-none truncate font-medium text-fg-muted">
            {line.result}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="flex-none text-label">{line.note ?? line.result}</span>
      </span>
      <ChevronRight
        aria-hidden="true"
        className={cn("size-3 flex-none transition-transform", expanded && "rotate-90")}
      />
    </button>
  );
}
