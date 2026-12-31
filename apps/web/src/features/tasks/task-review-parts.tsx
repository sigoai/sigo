import { TASK_DELIVERY_FEEDBACK_LIMIT } from "@sigo/tasks/contract";
import {
  useEffect,
  useId,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { cn } from "../../ui/index.ts";
import {
  isAppleTaskKeyboard,
  isEditableShortcutTarget,
  isTaskComposingKey,
} from "./task-undo-stack.ts";

/** A button of the next step. The main one also answers to the shortcut while the card or its field has the focus. */
export function StepButton({
  isMain = false,
  isPlain = false,
  className,
  children,
  ...props
}: Omit<ComponentProps<"button">, "type"> & {
  readonly isMain?: boolean;
  readonly isPlain?: boolean;
}) {
  return (
    <button
      type="button"
      aria-keyshortcuts={isMain ? "Meta+Enter Control+Enter" : undefined}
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
          className="hidden text-label opacity-60 group-focus/step:inline group-has-[textarea:focus]/step:inline"
        >
          {isAppleTaskKeyboard ? "\u2318\u23ce" : "Ctrl \u23ce"}
        </span>
      )}
    </button>
  );
}

export function StepSurface({
  header,
  title,
  text,
  onShortcut,
  children,
  ref,
}: {
  readonly header?: ReactNode;
  readonly title: string;
  readonly text?: string;
  /** What the filled button does. */
  readonly onShortcut?: (() => void) | undefined;
  /** The buttons, or a field that names itself after the title. */
  readonly children?: ReactNode | ((titleId: string) => ReactNode);
  readonly ref: Ref<HTMLElement>;
}) {
  const titleId = useId();
  return (
    <section
      ref={ref}
      tabIndex={-1}
      data-slot="task-review-card"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (!onShortcut || event.target !== event.currentTarget) return;
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.repeat) return;
        event.preventDefault();
        onShortcut();
      }}
      className="group/step mx-auto mt-2.5 mb-4 box-border w-[calc(100%-2rem)] max-w-178 flex-none rounded-panel bg-surface-popover px-4 py-3.5 text-body leading-5 text-fg shadow-composer outline-none focus-visible:shadow-composer-focus"
    >
      {header && <div className="mb-2 flex items-center gap-2 text-fg-subtle">{header}</div>}
      <h2 id={titleId} className="m-0 text-body-xl leading-5.5 font-semibold wrap-anywhere">
        {title}
      </h2>
      {text && <p className="m-0 mt-0.5 text-fg-muted">{text}</p>}
      {typeof children === "function"
        ? children(titleId)
        : children && <div className="mt-3.5 flex flex-wrap items-center gap-2">{children}</div>}
    </section>
  );
}

/** What should change. Its text is kept on this device until it is sent. */
export function ChangesField({
  titleId,
  value,
  problem,
  sendLabel,
  onChange,
  onCancel,
  onSend,
}: {
  readonly titleId: string;
  readonly value: string;
  readonly problem: string | undefined;
  readonly sendLabel: string;
  readonly onChange: (text: string) => void;
  readonly onCancel: () => void;
  readonly onSend: (feedback: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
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
    if (feedback) onSend(feedback);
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
      <textarea
        ref={field}
        rows={1}
        value={value}
        maxLength={TASK_DELIVERY_FEEDBACK_LIMIT}
        aria-labelledby={titleId}
        aria-describedby={problem ? problemId : undefined}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="mt-2 box-border field-sizing-content max-h-60 w-full resize-none rounded-row border-0 bg-fill-faint px-3 py-2 text-body-lg leading-5.5 text-fg outline-none focus:ring-2 focus:ring-line-focus"
      />
      {problem && (
        <p id={problemId} role="alert" className="m-0 mt-2 text-danger">
          {problem}
        </p>
      )}
      <div className="mt-3.5 flex items-center justify-end gap-2">
        <StepButton isPlain onClick={onCancel}>
          Cancel
        </StepButton>
        <StepButton isMain disabled={!feedback} onClick={send}>
          {sendLabel}
        </StepButton>
      </div>
    </>
  );
}
