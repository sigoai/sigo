import { useQuestionSteps, type ChatTool } from "@sigo/conversations/headless";
import { CircleCheck } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { ChatToolRow } from "./chat-tool-row.tsx";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";
import { waitedLabel } from "./lib/waited.ts";

/** Request option emitted by core: `key` is the keystroke sent to the terminal (`1`, `2`, ...), `text` is the option label. */
interface RequestOption {
  key: string;
  text: string;
  /** Under the label in `fg-muted`, as the agent's question tool words it (decision 0119 §6). */
  description?: string | undefined;
  /** `Other reply…`: opens the terminal, where the agent takes typed text, instead of sending `key`. */
  opensTerminal?: boolean | undefined;
}

/** One of several questions asked together (decision 0141); `multiple`: it takes several answers. */
interface RequestQuestion {
  header?: string | undefined;
  question: string;
  options: readonly RequestOption[];
  multiple?: boolean | undefined;
}

/** Keys row in key mode: `key` passed to `onKey`, `glyph` rendered on cap, `label` for screen readers. */
const REQUEST_KEYS = [
  { key: "1", glyph: "1", label: "Send key 1" },
  { key: "2", glyph: "2", label: "Send key 2" },
  { key: "3", glyph: "3", label: "Send key 3" },
  { key: "enter", glyph: "⏎", label: "Send Enter" },
  { key: "esc", glyph: "esc", label: "Send Esc" },
] as const;

/** Who answered a request elsewhere and with what (decision 0092). */
interface RequestSettled {
  /** Device that answered; null when the answer was typed in the terminal itself. */
  device: string | null;
  /** The key or text sent; omitted when unknown (typed in the terminal). */
  answer?: { key: string } | { text: string } | undefined;
}

interface RequestCardProps extends Omit<React.ComponentProps<"section">, "children"> {
  /** Timestamp (ms) when waiting began; "Waiting for reply · N min" is computed inside the component using `now`. */
  waitedSince: number | null;
  /** Current timestamp provided by the caller's clock so the component stays pure. */
  now: number;
  /** Prompt question text (`status.msg`), or the question as the agent's question tool asks it; empty when only `tail` says it. */
  question: string;
  /** The question tool's short header, before `Waiting for reply` (decision 0119 §6). */
  header?: string | undefined;
  /** The options are only in the terminal (several questions at once, or a multiple choice): no keys, only the way there. */
  inTerminal?: boolean | undefined;
  /** Key mode: the terminal's last lines, so the card shows the prompt the keys answer, exactly as the agent drew it. */
  tail?: readonly string[] | undefined;
  /** Options emitted by core; switches to options mode (one row per option) when provided, otherwise key mode (`1`-`3`, `⏎`, `esc`). */
  options?: readonly RequestOption[] | undefined;
  /** The tool a permission request asks about, drawn as its Chat row opened to the change (decision 0106). */
  tool?: ChatTool | undefined;
  /**
   * Several questions asked together (decision 0141): asked one after another on the card, and answered all at once
   * through `onAnswer` after the last, so nothing reaches the terminal while the user is still choosing.
   */
  questions?: readonly RequestQuestion[] | undefined;
  /** Invoked with each question's picked option keys, in question order, once the last question is answered. */
  onAnswer?: ((picks: readonly (readonly string[])[]) => void) | undefined;
  /** Answered somewhere else: says who answered and what, and offers nothing to press (decision 0092). */
  settled?: RequestSettled | undefined;
  /** Invoked when a key or option is pressed: receives the key name to send to the terminal (`1`, `enter`, `esc`, or option `key`). */
  onKey: (key: string) => void;
  /** "Open in terminal": switches back to terminal view. */
  onTerminal: () => void;
}

/** The terminal fallback's way out: a plain secondary button, as on the Bot decision card (decision 0148). */
const TERMINAL_BUTTON =
  "ml-1 h-7 cursor-pointer rounded-capsule border-0 bg-fill-regular px-3 text-body font-medium text-fg hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none";

const OPEN_TERMINAL =
  "-ml-1 h-6.5 cursor-pointer rounded-capsule border-0 bg-transparent px-2 text-label font-medium text-accent underline underline-offset-2 hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none";

const KEYCAP =
  "grid size-5 flex-none place-items-center rounded-inner bg-fill-faint font-mono text-caption text-fg-muted";

/**
 * Desktop request (RequestCard board `platform=desk`, decisions 0031, 0116, 0117): sits inside the Chat composer above
 * its text field, which draws the frame. Options are rows with their key in a soft keycap; arrows move the focus onto
 * them and 1-9 pick. Never infers or highlights a recommended option (rule A5).
 */
function RequestCard({
  waitedSince,
  now,
  question,
  header,
  inTerminal,
  tail,
  options,
  tool,
  questions,
  onAnswer,
  settled,
  onKey,
  onTerminal,
  className,
  ...props
}: RequestCardProps) {
  if (settled) {
    return (
      <SettledCard
        {...props}
        className={className}
        question={question}
        options={options}
        settled={settled}
      />
    );
  }
  const waited = waitedLabel(waitedSince, now);
  if (questions && questions.length > 0 && onAnswer)
    return (
      <QuestionSteps
        // A new ask starts over at its first question.
        key={JSON.stringify(questions.map((item) => item.question))}
        {...props}
        className={className}
        questions={questions}
        waited={waited}
        onAnswer={onAnswer}
        onTerminal={onTerminal}
      />
    );
  return (
    <section
      {...props}
      aria-label="Waiting for reply"
      data-slot="request-card"
      data-request-mode={inTerminal ? "terminal" : options ? "options" : "keys"}
      className={cn("flex flex-col gap-2 font-sans text-fg", className)}
    >
      <WaitingLine parts={[header, "Waiting for reply", waited]} />
      {question && (
        <p className="m-0 px-1 text-body-xl leading-5.5 font-medium text-fg">{question}</p>
      )}
      {tool && <ChatToolRow tool={tool} />}
      {inTerminal ? (
        <>
          <p className="m-0 px-1 text-label text-fg-subtle">
            This one can only be answered in the terminal
          </p>
          <div className="flex items-center">
            <button type="button" onClick={onTerminal} className={TERMINAL_BUTTON}>
              Open in terminal
            </button>
          </div>
        </>
      ) : options ? (
        <RequestOptions question={question} options={options} onKey={onKey} onTerminal={onTerminal} />
      ) : (
        <>
          <TerminalTail lines={tail} />
          <div className="flex flex-wrap items-center gap-1.5 px-1">
            {REQUEST_KEYS.map((item) => (
              <button
                key={item.key}
                type="button"
                aria-label={item.label}
                onClick={() => onKey(item.key)}
                className={cn(
                  KEYCAP,
                  "h-6 w-auto min-w-6 cursor-pointer border-0 px-1.5 hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
                )}
              >
                {item.glyph}
              </button>
            ))}
            <span className="ml-1 text-label text-fg-subtle">Keys go directly to the terminal</span>
            <span className="flex-1" />
            <button type="button" onClick={onTerminal} className={cn(OPEN_TERMINAL, "-mr-1 ml-0")}>
              Open in terminal
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** The card's first line: what is known of the request, ` · ` apart; the words say it waits, without a mark (decision 0148). */
function WaitingLine({ parts }: { parts: readonly (string | null | undefined)[] }) {
  return (
    <div className="px-1 text-label font-medium text-fg-subtle">
      {parts.filter(Boolean).join(" · ")}
    </div>
  );
}

/**
 * Several questions one after another (decision 0141). A single choice moves on as soon as it is picked; a multiple
 * choice toggles its rows and moves on with `Next`. `Back` returns to the question before, its pick kept. The last
 * answer sends every pick at once; `Other reply…` opens the terminal, where the agent still waits on the first.
 */
function QuestionSteps({
  questions,
  waited,
  onAnswer,
  onTerminal,
  className,
  ...props
}: Omit<React.ComponentProps<"section">, "children"> & {
  questions: readonly RequestQuestion[];
  waited: string | null;
  onAnswer: (picks: readonly (readonly string[])[]) => void;
  onTerminal: () => void;
}) {
  const { step, last, chosen, multiple, choose, advance, back } = useQuestionSteps(
    questions,
    onAnswer,
  );
  const current = questions[step];
  if (!current) return null;
  return (
    <section
      {...props}
      aria-label="Waiting for reply"
      data-slot="request-card"
      data-request-mode="questions"
      className={cn("flex flex-col gap-2 font-sans text-fg", className)}
    >
      <WaitingLine
        parts={[current.header, `${step + 1} of ${questions.length}`, "Waiting for reply", waited]}
      />
      <p className="m-0 px-1 text-body-xl leading-5.5 font-medium text-fg">{current.question}</p>
      <RequestOptions
        key={step}
        question={current.question}
        options={current.options}
        checked={multiple ? chosen : undefined}
        onKey={choose}
        onTerminal={onTerminal}
      />
      {(step > 0 || multiple) && (
        <div className="flex items-center px-1">
          {step > 0 && (
            <button type="button" onClick={back} className={OPEN_TERMINAL}>
              Back
            </button>
          )}
          <span className="flex-1" />
          {multiple && (
            <button
              type="button"
              disabled={chosen.length === 0}
              onClick={advance}
              className={cn(
                OPEN_TERMINAL,
                "-mr-1 ml-0 disabled:cursor-default disabled:text-fg-subtle disabled:hover:bg-transparent",
              )}
            >
              {last ? "Send" : "Next"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** A key pressed this soon was meant for what was here before (rule A6). */
const KEYS_WAIT_MS = 600;

/**
 * The options as rows (decisions 0117, 0148). None stands out until the keyboard is on it, marked with fill-hover (A5).
 * The group, never an option, takes the keyboard when the request arrives while the keyboard is already in this thread
 * (A16), so a pane in the background never takes focus. Arrows move onto the options, 1-9 pick the one with that key,
 * and Enter picks one only after the arrows moved to it (A6).
 */
function RequestOptions({
  question,
  options,
  checked,
  onKey,
  onTerminal,
}: {
  question: string;
  options: readonly RequestOption[];
  /** A multiple choice's picked keys: its rows are checkboxes, and picking one toggles it. */
  checked?: readonly string[] | undefined;
  onKey: (key: string) => void;
  onTerminal: () => void;
}) {
  const pick = (option: RequestOption) => (option.opensTerminal ? onTerminal() : onKey(option.key));
  const [entry, setEntry] = useState(0);
  const arrowed = useRef(false);
  const shownAt = useRef(Number.POSITIVE_INFINITY);
  const asked = JSON.stringify([question, options]);
  const group = useRef<HTMLDivElement>(null);
  const rows = () => [...(group.current?.querySelectorAll("button") ?? [])];
  useEffect(() => {
    const thread = group.current?.closest("[data-slot=chat-thread]");
    if (thread?.contains(document.activeElement)) group.current?.focus();
  }, []);
  useEffect(() => {
    // Other options are another question, even in the same card.
    shownAt.current = performance.now();
    arrowed.current = false;
  }, [asked]);

  function onKeyDown(event: React.KeyboardEvent) {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      event.preventDefault();
      arrowed.current = true;
      const all = rows();
      const from = all.findIndex((row) => row === document.activeElement);
      // From the group itself, down goes to the first and up to the last.
      const to = from < 0 ? (step > 0 ? 0 : all.length - 1) : from + step + all.length;
      all[to % all.length]?.focus();
      return;
    }
    if (event.key === "Enter" && !arrowed.current) return event.preventDefault();
    if (event.repeat || performance.now() - shownAt.current < KEYS_WAIT_MS) return;
    // By key, not position: an option can be answered by `esc` instead of its number (Codex, decision 0131).
    const picked = /^[1-9]$/.test(event.key)
      ? options.find((option) => option.key === event.key)
      : undefined;
    if (!picked) return;
    event.preventDefault();
    pick(picked);
  }

  return (
    <div
      ref={group}
      role="group"
      aria-label="Options"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="flex flex-col gap-0.5 rounded-row outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      {options.map((option, index) => (
        <button
          key={option.key}
          type="button"
          {...(checked &&
            !option.opensTerminal && {
              role: "checkbox",
              "aria-checked": checked.includes(option.key),
            })}
          tabIndex={index === entry ? 0 : -1}
          onFocus={() => setEntry(index)}
          onClick={() => pick(option)}
          className={cn(
            "flex w-full cursor-pointer gap-2.5 rounded-row border-0 bg-transparent px-2 text-left text-body-lg text-fg transition-colors hover:bg-fill-hover focus:bg-fill-hover focus-visible:outline-none",
            // An option shows all its words; its key stays on the first line (rule A2).
            "min-h-8 items-start py-1.5",
          )}
        >
          <span
            className={cn(KEYCAP, checked?.includes(option.key) && "bg-accent text-fg-on-accent")}
          >
            {option.key}
          </span>{" "}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="wrap-anywhere">{option.text}</span>
            {option.description && (
              <span className="text-label text-fg-muted">{option.description}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

/** The terminal's last lines on its own surface, blank lines at either end dropped; nothing when there are none. */
/**
 * The terminal's last lines. Quick reply reads 12, which fit without scrolling; a longer read stays scrolled to its end,
 * where the prompt is, as the lines change.
 */
function TerminalTail({ lines }: { lines: readonly string[] | undefined }) {
  const box = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);
  const first = lines?.findIndex((line) => line.trim() !== "") ?? -1;
  if (!lines || first < 0) return null;
  const last = lines.findLastIndex((line) => line.trim() !== "");
  return (
    <pre
      ref={box}
      aria-label="Terminal"
      {...thinScrollPointer}
      className="thin-scroll m-0 max-h-52 overflow-auto rounded-row bg-surface-terminal px-2.5 py-2 font-mono text-caption leading-4 whitespace-pre text-fg-terminal"
    >
      {lines.slice(first, last + 1).join("\n")}
    </pre>
  );
}

/** After another device or the terminal answered, in the same place: who answered, the dimmed question, and the answer. */
function SettledCard({
  question,
  options,
  settled: { device, answer },
  className,
  ...props
}: Omit<React.ComponentProps<"section">, "children"> &
  Pick<RequestCardProps, "question" | "options"> & { settled: RequestSettled }) {
  const key = answer && "key" in answer ? answer.key : undefined;
  const glyph = REQUEST_KEYS.find((item) => item.key === key)?.glyph ?? key;
  const text = answer && "text" in answer ? answer.text : options?.find((o) => o.key === key)?.text;
  return (
    <section
      {...props}
      aria-label="Answered"
      data-slot="request-card"
      data-request-mode="settled"
      className={cn("flex flex-col gap-2 font-sans text-fg", className)}
    >
      <div role="status" className="flex items-center gap-2 px-1 text-label text-fg-muted">
        <CircleCheck
          aria-hidden="true"
          size={13}
          strokeWidth={1.8}
          className="flex-none text-status-done"
        />
        {device ? `Answered on ${device} · just now` : "Answered in the terminal"}
      </div>
      {/* Board dims the question to fg-subtle; that is under 4.5:1 in dark (WCAG 1.4.3), so fg-muted. */}
      {question && (
        <p className="m-0 px-1 text-body-xl leading-5.5 font-medium text-fg-muted">{question}</p>
      )}
      {answer && (
        <p className="m-0 flex items-center gap-2 px-1 text-body-lg leading-5.5 text-fg">
          {glyph && <span className={KEYCAP}>{glyph}</span>}
          {text && <span className="min-w-0 truncate">{text}</span>}
        </p>
      )}
    </section>
  );
}

export { RequestCard };
export type { RequestCardProps, RequestOption, RequestQuestion, RequestSettled };
