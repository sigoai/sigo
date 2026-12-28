import type {
  LarkMark,
  LarkSetupButton,
  LarkSetupStep,
  LarkSetupView,
  LarkStepBody,
  LarkTask,
} from "@sigo/chat-apps/headless";
import { Check, Copy } from "lucide-react";
import {
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefCallback,
} from "react";

import { Button, buttonVariants, cn, DialogTitle, useCopied } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { isApple } from "../keyboard/shortcuts.ts";
import {
  BOT_SETTINGS_FIELD_LABEL_CLASS,
  BOT_SETTINGS_INPUT_CLASS,
} from "./bot-settings-section.tsx";
import { CODE_NOT_COPIED, PairStep } from "./lark-pair-step.tsx";

const LINK =
  "text-body font-medium text-fg underline decoration-1 underline-offset-3 outline-none rounded-inner focus-visible:ring-2 focus-visible:ring-line-focus";
const HINT = "m-0 text-label text-pretty text-fg-subtle";

/** Lark: four steps in one dialog that never locks (decision 0226). */
export function LarkSetup({
  view,
  busy,
}: {
  readonly view: LarkSetupView;
  readonly busy: boolean;
}) {
  const { filled, plain } = view;
  const primary = useRef<HTMLElement>(null);
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing)
      return;
    event.preventDefault();
    primary.current?.click();
  }
  return (
    // The shortcut belongs to the whole dialog, whichever field has the focus.
    <div onKeyDown={onKeyDown} className="flex flex-col">
      <DialogTitle className="m-0 text-title font-semibold">{view.title}</DialogTitle>
      <ol className="m-0 mt-4.5 flex list-none flex-col gap-3.5 p-0">
        {view.steps.map((step, index) => (
          <Step key={step.name} step={step} number={index + 1} busy={busy} />
        ))}
      </ol>
      {view.terms && (
        <p className={cn(HINT, "mt-4.5 border-t border-line-hair pt-3")}>{view.terms}</p>
      )}
      {view.failure && (
        <p role="alert" className="m-0 mt-1.5 text-label text-danger">
          {view.failure}
        </p>
      )}
      <footer className="mt-6 flex items-center justify-end gap-2">
        {view.progress && (
          <span role="status" className="flex-1 text-label text-fg-subtle">
            {view.progress}
          </span>
        )}
        <Button type="button" variant="ghost" disabled={plain.disabled} onClick={plain.press}>
          {plain.label}
        </Button>
        {filled && (
          <Filled
            button={filled}
            target={(element) => {
              primary.current = element;
            }}
          />
        )}
      </footer>
    </div>
  );
}

/** What leads on, which the shortcut of the dialog presses too. */
function Filled({
  button,
  target,
}: {
  readonly button: LarkSetupButton;
  readonly target: RefCallback<HTMLElement>;
}) {
  const { label, press, disabled, url, copies } = button;
  const content = (
    <>
      {label}
      {!disabled && (
        <kbd aria-hidden="true" className="font-sans text-label font-normal opacity-60">
          {isApple ? "\u2318\u23ce" : "Ctrl+\u23ce"}
        </kbd>
      )}
    </>
  );
  function onClick() {
    if (copies !== undefined) void copyText(copies, CODE_NOT_COPIED);
    press();
  }
  if (url)
    return (
      <a
        ref={target}
        href={url}
        target="_blank"
        rel="noreferrer"
        aria-keyshortcuts="Meta+Enter Control+Enter"
        onClick={onClick}
        className={cn(buttonVariants({ variant: "primary" }), "no-underline")}
      >
        {content}
      </a>
    );
  return (
    <Button
      ref={target}
      type="button"
      variant={disabled ? "secondary" : "primary"}
      disabled={disabled}
      aria-keyshortcuts="Meta+Enter Control+Enter"
      onClick={onClick}
    >
      {content}
    </Button>
  );
}

function Step({
  step,
  number,
  busy,
}: {
  readonly step: LarkSetupStep;
  readonly number: number;
  readonly busy: boolean;
}) {
  const { name, note, mark, show, body } = step;
  return (
    <li className="flex gap-3" aria-current={mark === "now" ? "step" : undefined}>
      <StepMark mark={mark} number={number} />
      <div className="min-w-0 flex-1">
        <h3
          className={cn(
            "m-0 text-body",
            mark === "now" ? "font-semibold text-fg" : "font-medium text-fg-muted",
          )}
        >
          {name}
          {note && <span className="font-normal text-fg-subtle"> {note}</span>}
          {show && (
            <button
              type="button"
              aria-label={`Show ${name}`}
              onClick={show}
              className={cn(LINK, "ml-1 cursor-pointer border-0 bg-transparent p-0")}
            >
              Show
            </button>
          )}
        </h3>
        {body && <StepContent body={body} busy={busy} />}
      </div>
    </li>
  );
}

function StepMark({
  mark,
  number,
}: {
  readonly mark: LarkSetupStep["mark"];
  readonly number: number;
}) {
  if (mark === "done")
    return (
      <span className="grid size-5 flex-none place-items-center text-status-done">
        <Check role="img" aria-label="Done" strokeWidth={3} className="size-4" />
      </span>
    );
  if (mark === "passed")
    return (
      <svg
        role="img"
        aria-label="Passed, not checked"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        className="size-5 flex-none text-fg-subtle"
      >
        <circle cx="10" cy="10" r="8" strokeDasharray="2.2 2.827" />
        <path strokeLinecap="round" d="m6.8 10.3 2.2 2.2 4.2-4.7" />
      </svg>
    );
  return (
    <span
      className={cn(
        "grid size-5 flex-none place-items-center rounded-capsule text-label font-medium tabular-nums",
        mark === "now" ? "bg-fill-primary text-fg-on-primary" : "bg-fill-regular text-fg-muted",
      )}
    >
      {number}
    </span>
  );
}

function StepContent({ body, busy }: { readonly body: LarkStepBody; readonly busy: boolean }) {
  switch (body.kind) {
    case "create":
      return <CreateStep body={body} />;
    case "connect":
      return <ConnectStep body={body} busy={busy} />;
    case "finish":
      return (
        <>
          {body.cannot && (
            <p role="status" className={cn(HINT, "mt-1.5")}>
              {body.cannot}
            </p>
          )}
          <ul className="m-0 mt-1 list-none p-0">
            {body.tasks.map((task) => (
              <Task key={task.name} task={task} />
            ))}
          </ul>
        </>
      );
    case "pair":
      return <PairStep body={body} />;
  }
}

function CreateStep({ body }: { readonly body: Extract<LarkStepBody, { kind: "create" }> }) {
  // It stays, so that the owner sees in the console what they did here.
  const [copied, setCopied] = useState(false);
  async function copy() {
    const failure = "Could not copy the permissions. Check that this page may use the clipboard.";
    setCopied(await copyText(body.permissions, failure));
  }
  return (
    <div className="mt-1 flex flex-col items-start">
      <a href={body.console} target="_blank" rel="noreferrer" className={LINK}>
        Open Lark Developer Console
      </a>
      <p className="m-0 mt-2.5 text-body text-pretty text-fg-muted">
        Create a custom app, turn on <b className="font-medium text-fg">Bot</b> in Add Features, and
        import these in Permissions &amp; Scopes:
      </p>
      <button
        type="button"
        onClick={() => void copy()}
        className="mt-2 inline-flex h-7 cursor-pointer items-center gap-2 rounded-row border-0 bg-fill-regular px-2 text-body font-medium text-fg outline-none hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        {copied ? (
          <Check aria-hidden="true" strokeWidth={3} className="size-4" />
        ) : (
          <Copy aria-hidden="true" className="size-3.5" />
        )}
        {copied ? "Copied" : "Copy permissions"}
      </button>
      <p className={cn(HINT, "mt-1.5")}>{body.note}</p>
    </div>
  );
}

function ConnectStep({
  body,
  busy,
}: {
  readonly body: Extract<LarkStepBody, { kind: "connect" }>;
  readonly busy: boolean;
}) {
  const help = useId();
  return (
    <div className="mt-2 flex flex-col gap-2.5">
      <Field label="App ID">
        <input
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="cli_..."
          className={cn(BOT_SETTINGS_INPUT_CLASS, "h-9 px-3 font-normal")}
          value={body.appId}
          disabled={busy}
          aria-invalid={body.refused}
          onChange={(event) => body.editAppId(event.target.value)}
        />
      </Field>
      <Field label="App Secret">
        <input
          type="password"
          autoComplete="off"
          placeholder="Paste the App Secret"
          className={cn(BOT_SETTINGS_INPUT_CLASS, "h-9 px-3 font-normal")}
          value={body.appSecret}
          disabled={busy}
          aria-invalid={body.refused}
          aria-describedby={help}
          onChange={(event) => body.editAppSecret(event.target.value)}
        />
      </Field>
      <p id={help} role="status" className={cn(HINT, "-mt-1", body.refused && "text-danger")}>
        {body.help}
      </p>
    </div>
  );
}

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <label className={cn(BOT_SETTINGS_FIELD_LABEL_CLASS, "flex flex-col gap-1.5")}>
      {label}
      {children}
    </label>
  );
}

const MARK_LABELS: Record<LarkMark, string> = {
  checked: "Checked",
  open: "Not done yet",
  unseen: "Sigo cannot check this",
};

function TaskMark({ mark }: { readonly mark: LarkMark }) {
  if (mark === "checked")
    return (
      <Check
        role="img"
        aria-label={MARK_LABELS.checked}
        strokeWidth={3}
        className="mt-0.5 size-4 flex-none text-status-done"
      />
    );
  return (
    <svg
      role="img"
      aria-label={MARK_LABELS[mark]}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      className="mt-0.5 size-4 flex-none text-fg-subtle"
    >
      <circle cx="8" cy="8" r="5.5" {...(mark === "unseen" && { strokeDasharray: "2.2 2.12" })} />
    </svg>
  );
}

function Task({ task }: { readonly task: LarkTask }) {
  return (
    <li className="flex gap-2.5 py-2 not-first:border-t not-first:border-line-hair">
      <TaskMark mark={task.mark} />
      <div className="min-w-0 flex-1 text-body text-fg">
        {task.name}
        {task.names && (
          <div className="mt-1 -ml-1.5 flex flex-col items-start">
            {task.names.map((name) => (
              <CopyName key={name} name={name} />
            ))}
          </div>
        )}
        <p className={cn(HINT, "mt-0.5", task.bad && "text-danger")}>{task.detail}</p>
      </div>
      <a
        href={task.url}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open in Lark: ${task.name}`}
        className={cn(LINK, "self-start")}
      >
        Open
      </a>
    </li>
  );
}

function CopyName({ name }: { readonly name: string }) {
  const [copied, copy] = useCopied();
  return (
    <button
      type="button"
      aria-label={copied ? `Copied ${name}` : `Copy ${name}`}
      onClick={() => copy(() => copyText(name, "Could not copy the name. Select it instead."))}
      className="inline-flex min-h-6 max-w-full cursor-pointer items-center gap-1.5 rounded-row border-0 bg-transparent px-1.5 text-left font-mono text-label text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <span className="min-w-0 wrap-anywhere">{name}</span>
      {copied ? (
        <Check aria-hidden="true" className="size-3.5 flex-none" />
      ) : (
        <Copy aria-hidden="true" className="size-3.5 flex-none" />
      )}
    </button>
  );
}
