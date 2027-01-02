import { TASK_DELIVERY_FEEDBACK_LIMIT } from "@sigo/tasks/contract";
import {
  createContext,
  use,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from "react";

import { cn } from "../../ui/index.ts";
import {
  isAppleTaskKeyboard,
  isEditableShortcutTarget,
  isTaskComposingKey,
} from "./task-undo-stack.ts";

// The next step is one row (DeskTaskDetail board, `review*`; decision 0273).

/** Long enough that a second press of the same key or button does not answer what came in its place. */
const GUARD_MS = 600;

const Guarded = createContext(false);

/** True for a moment after the card became another one. `card` names which one it is. */
export function useStepGuard(card: string): boolean {
  const [settled, setSettled] = useState<string>();
  useEffect(() => {
    const timer = setTimeout(() => setSettled(card), GUARD_MS);
    return () => clearTimeout(timer);
  }, [card]);
  return settled !== card;
}

/** A button of the next step. The main one also answers to the shortcut while the card or its field has the focus. */
export function StepButton({
  isMain = false,
  isPlain = false,
  hint,
  className,
  children,
  ...props
}: Omit<ComponentProps<"button">, "type"> & {
  readonly isMain?: boolean;
  readonly isPlain?: boolean;
  /** Another key that does the same. */
  readonly hint?: string | undefined;
}) {
  const isGuarded = use(Guarded);
  return (
    <button
      type="button"
      aria-keyshortcuts={isMain ? `Meta+Enter Control+Enter${hint ? ` ${hint}` : ""}` : undefined}
      aria-disabled={isGuarded || undefined}
      className={cn(
        "flex h-8 flex-none cursor-pointer items-center gap-2 rounded-capsule border-0 px-3.5 text-body font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:bg-fill-regular disabled:text-fg-disabled",
        isMain
          ? "bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90"
          : isPlain
            ? "bg-transparent text-fg hover:bg-fill-regular"
            : "bg-fill-regular text-fg hover:bg-fill-strong",
        className,
      )}
      {...props}
    >
      {children}
      {isMain && (
        <span
          aria-hidden="true"
          className={cn(
            "text-label opacity-60",
            !hint && "hidden group-focus/step:inline group-has-[textarea:focus]/step:inline",
          )}
        >
          {hint ?? (isAppleTaskKeyboard ? "\u2318\u23ce" : "Ctrl \u23ce")}
        </span>
      )}
    </button>
  );
}

const SURFACE_CLASS =
  "group/step pointer-events-auto box-border flex min-h-14 w-full flex-none gap-2 rounded-panel bg-surface-popover py-2.5 pr-3 pl-4 text-body leading-5 text-fg shadow-composer outline-none focus-visible:shadow-composer-focus";

/** What waits, what to know about it, and the answers at its right. */
export function StepSurface({
  title,
  text,
  also,
  isGuarded,
  onShortcut,
  children,
  ref,
}: {
  readonly title: string;
  readonly text?: string | undefined;
  /** What the filled button does besides. It has a line of its own, so that nobody takes it for a part of `text`. */
  readonly also?: string | undefined;
  /** It came a moment ago, so it takes no key and no press yet. */
  readonly isGuarded: boolean;
  /** What the filled button does. */
  readonly onShortcut?: (() => void) | undefined;
  /** The buttons, or a field that names itself after the title. */
  readonly children?: ReactNode | ((title: ReactNode, titleId: string) => ReactNode);
  readonly ref: Ref<HTMLElement>;
}) {
  const titleId = useId();
  const hasField = typeof children === "function";
  function guard(event: SyntheticEvent) {
    if (!isGuarded || !(event.target instanceof Element) || !event.target.closest("button")) return;
    event.preventDefault();
    event.stopPropagation();
  }
  return (
    <section
      ref={ref}
      tabIndex={-1}
      data-slot="task-review-card"
      aria-labelledby={titleId}
      onPointerDownCapture={guard}
      onClickCapture={guard}
      onKeyDown={(event) => {
        if (!onShortcut || event.target !== event.currentTarget) return;
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.repeat) return;
        event.preventDefault();
        if (!isGuarded) onShortcut();
      }}
      className={cn(
        SURFACE_CLASS,
        hasField
          ? "items-end has-[textarea:focus]:ring-2 has-[textarea:focus]:ring-line-focus"
          : "items-center",
      )}
    >
      <Guarded value={isGuarded}>
        {hasField ? (
          children(
            <h2 id={titleId} className="m-0 text-label leading-4 font-normal text-fg-subtle">
              {title}
            </h2>,
            titleId,
          )
        ) : (
          <>
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="m-0 text-body leading-5 font-semibold wrap-anywhere">
                {title}
              </h2>
              {text && (
                <p className="m-0 text-label leading-4 wrap-anywhere text-fg-muted">{text}</p>
              )}
              {also && (
                <p className="m-0 text-label leading-4 wrap-anywhere text-fg-muted">{also}</p>
              )}
            </div>
            {children}
          </>
        )}
      </Guarded>
    </section>
  );
}

/** What should change. Its text is kept on this device until it is sent. */
export function ChangesField({
  title,
  titleId,
  value,
  problem,
  sendLabel,
  onChange,
  onCancel,
  onSend,
}: {
  readonly title: ReactNode;
  readonly titleId: string;
  readonly value: string;
  readonly problem: string | undefined;
  readonly sendLabel: string;
  readonly onChange: (text: string) => void;
  readonly onCancel: () => void;
  readonly onSend: (feedback: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const isGuarded = use(Guarded);
  const problemId = useId();
  const feedback = value.trim();
  // A press opened it to be written in, or words came back to it. The caret goes behind them.
  useEffect(() => {
    const element = field.current;
    if (!element || isEditableShortcutTarget(document.activeElement)) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);

  function send() {
    if (feedback && !isGuarded) onSend(feedback);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (isTaskComposingKey(event.nativeEvent)) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!event.repeat) send();
    } else if (event.key === "Escape") {
      // Leaves the field, not the page.
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  }

  return (
    <>
      <div className="min-w-0 flex-1">
        {title}
        <textarea
          ref={field}
          rows={1}
          value={value}
          maxLength={TASK_DELIVERY_FEEDBACK_LIMIT}
          aria-labelledby={titleId}
          aria-describedby={problem ? problemId : undefined}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          className="m-0 block field-sizing-content max-h-[50vh] w-full resize-none border-0 bg-transparent p-0 text-body-lg leading-5 text-fg outline-none"
        />
        {problem && (
          <p id={problemId} role="alert" className="m-0 mt-0.5 text-label leading-4 text-danger">
            {problem}
          </p>
        )}
      </div>
      <StepButton isPlain onClick={onCancel}>
        Cancel
      </StepButton>
      <StepButton isMain disabled={!feedback} onClick={send}>
        {sendLabel}
      </StepButton>
    </>
  );
}
