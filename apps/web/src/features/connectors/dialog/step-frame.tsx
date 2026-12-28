import { Laptop } from "lucide-react";
import { createContext, use, useId, type KeyboardEvent, type ReactNode } from "react";

import { cn, ConnectorMark, DialogTitle, Spinner, thinScrollPointer } from "../../../ui/index.ts";
import { isApple } from "../../keyboard/shortcuts.ts";

// The one shape of every step of `Add a connector` after the catalog (DeskAddConnector board):
// what happens, what is needed, then the buttons.

/** False where a step is drawn without a dialog around it, such as in the Gallery. */
export const InDialog = createContext(true);

export function StepTitle({ children }: { readonly children: ReactNode }) {
  const className = "m-0 text-title leading-6 font-semibold text-pretty text-fg";
  return use(InDialog) ? (
    <DialogTitle className={className}>{children}</DialogTitle>
  ) : (
    <h2 className={className}>{children}</h2>
  );
}

const BUTTON =
  "inline-flex h-8 flex-none cursor-pointer items-center justify-center gap-2 rounded-capsule border-0 px-3.5 text-body font-medium whitespace-nowrap no-underline transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default";
const BUTTON_TONE = {
  quiet: "bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg",
  soft: "bg-fill-regular text-fg hover:bg-fill-strong",
  main: "bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90 disabled:bg-fill-regular disabled:text-fg-disabled",
} as const;

/** The small button of a row, a field or a code. */
export const SMALL_BUTTON =
  "inline-flex h-7 flex-none cursor-pointer items-center justify-center rounded-capsule border-0 px-3 text-label font-medium whitespace-nowrap no-underline transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled";
export const SMALL_BUTTON_TONE = {
  quiet: "bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg",
  soft: "bg-fill-regular text-fg hover:bg-fill-strong",
} as const;

export const STEP_HELP = "m-0 text-label text-pretty text-fg-subtle";

export interface StepButton {
  readonly label: string;
  /** `main` is the one filled button and answers to Command-Return. */
  readonly tone: "main" | "soft";
  readonly onPress: () => void;
  readonly disabled?: boolean | undefined;
  readonly busy?: boolean | undefined;
  /** The filled button of a step that only leads somewhere else has no key. */
  readonly noKey?: boolean | undefined;
}

export interface StepFrameProps {
  /** The way of a sign-in, from the service to the computer. */
  readonly way?: { readonly mark: string | undefined; readonly state: "go" | "full" | "cut" };
  readonly title: string;
  readonly lead?: ReactNode;
  /** What is needed: a code, fields, the tools of a server. */
  readonly children?: ReactNode;
  /** What Sigo does right now. */
  readonly now?: string | undefined;
  readonly help?: string | undefined;
  /** Another way to do the same, at the left. */
  readonly quiet?: { readonly label: string; readonly onPress: () => void } | undefined;
  readonly button?: StepButton | undefined;
  /** What leaving is called where there is nothing to cancel. */
  readonly cancelLabel?: string | undefined;
  readonly onCancel: () => void;
}

export function StepFrame({
  way,
  title,
  lead,
  children,
  now,
  help,
  quiet,
  button,
  cancelLabel = "Cancel",
  onCancel,
}: StepFrameProps) {
  const helpId = useId();
  const usable = button && !button.disabled && !button.busy;
  const answersToKey = button?.tone === "main" && !button.noKey;

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if (!(isApple ? event.metaKey : event.ctrlKey)) return;
    event.preventDefault();
    if (usable && answersToKey) button.onPress();
  }

  return (
    <form
      noValidate
      data-slot="connector-step"
      className="m-0 flex min-h-0 max-w-none flex-col gap-0"
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault();
        if (usable) button.onPress();
      }}
    >
      <div {...thinScrollPointer} className="thin-scroll -m-1 min-h-0 overflow-y-auto p-1">
        {way && <StepWay {...way} />}
        <StepTitle>{title}</StepTitle>
        {lead !== undefined && (
          <p className="m-0 mt-1 text-body leading-5 text-pretty text-fg-muted">{lead}</p>
        )}
        {children}
        {/* It stays in the tree, so that a screen reader hears each change of it. */}
        <p
          role="status"
          className={cn("m-0 text-body leading-5 font-medium text-fg", now && "mt-4")}
        >
          {now}
        </p>
        {help !== undefined && (
          <p id={helpId} className={cn(STEP_HELP, now ? "mt-1" : "mt-4")}>
            {help}
          </p>
        )}
      </div>
      <footer className="mt-6 flex flex-none items-center gap-2">
        {quiet && (
          <button
            type="button"
            onClick={quiet.onPress}
            className={cn(BUTTON, BUTTON_TONE.quiet, "-ml-3.5")}
          >
            {quiet.label}
          </button>
        )}
        <span className="flex-1" />
        <button type="button" onClick={onCancel} className={cn(BUTTON, BUTTON_TONE.quiet)}>
          {cancelLabel}
        </button>
        {button && (
          <button
            type="submit"
            disabled={button.disabled}
            aria-disabled={button.busy || undefined}
            aria-busy={button.busy || undefined}
            aria-describedby={button.disabled && help !== undefined ? helpId : undefined}
            data-slot="connector-step-button"
            className={cn(BUTTON, BUTTON_TONE[button.tone])}
          >
            {button.busy && <Spinner className="size-3.5" />}
            {button.label}
            {usable && answersToKey && (
              <span aria-hidden="true" className="text-label font-normal opacity-60">
                {isApple ? "⌘⏎" : "Ctrl ⏎"}
              </span>
            )}
          </button>
        )}
      </footer>
    </form>
  );
}

const DOTS = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;

/** The dots run while Sigo waits, are full while it saves, and stop short when nothing arrived. */
function StepWay({ mark, state }: NonNullable<StepFrameProps["way"]>) {
  return (
    <div
      aria-hidden="true"
      data-way={state}
      className="connector-way mb-4.5 flex items-center gap-3.5"
    >
      <ConnectorMark mark={mark} className="size-7" />
      <span className="flex gap-1.75">
        {DOTS.map((dot) => (
          <i
            key={dot}
            style={{ animationDelay: `calc(${dot} * 120ms)` }}
            className="size-1 rounded-capsule bg-fg"
          />
        ))}
      </span>
      <Laptop className="size-7 text-fg" strokeWidth={1.5} />
    </div>
  );
}

/** A labelled field. `trouble` is said under it and read with it. */
export function StepField({
  label,
  help,
  trouble,
  children,
}: {
  readonly label: string;
  readonly help?: string | undefined;
  readonly trouble?: string | undefined;
  readonly children: (field: {
    readonly id: string;
    readonly describedBy: string | undefined;
    readonly invalid: boolean;
  }) => ReactNode;
}) {
  const id = useId();
  const said = trouble ?? help;
  const describedBy = said === undefined ? undefined : `${id}-help`;
  return (
    <div className="mt-4.5 flex flex-col gap-1.5">
      <label htmlFor={id} className="text-label font-medium text-fg-muted">
        {label}
      </label>
      {children({ id, describedBy, invalid: trouble !== undefined })}
      {said !== undefined && (
        <p
          id={describedBy}
          role={trouble === undefined ? undefined : "alert"}
          className={cn(STEP_HELP, trouble !== undefined && "text-danger")}
        >
          {said}
        </p>
      )}
    </div>
  );
}

/** The well around an input. */
export const STEP_INPUT_WELL =
  "flex h-9 items-center gap-2 rounded-row bg-fill-faint px-3 ring-1 ring-line-well ring-inset focus-within:ring-2 focus-within:ring-line-focus";
export const STEP_INPUT =
  "min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-fg outline-none placeholder:text-fg-subtle";
