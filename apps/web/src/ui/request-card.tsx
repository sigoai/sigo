import type { ChatTool } from "@sigo/conversations/headless";
import { CircleCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type * as React from "react";

import { ChatToolRow } from "./chat-tool-row.tsx";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";
import { waitedLabel } from "./lib/waited.ts";

/** Request option emitted by core: `key` is the keystroke sent to the terminal (`1`, `2`, ...), `text` is the option label. */
interface RequestOption {
  key: string;
  text: string;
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
  /** Prompt question text (`status.msg`). */
  question: string;
  /** Key mode: the terminal's last lines, so the card shows the prompt the keys answer, exactly as the agent drew it. */
  tail?: readonly string[] | undefined;
  /** Options emitted by core; switches to options mode (one row per option) when provided, otherwise key mode (`1`-`3`, `⏎`, `esc`). */
  options?: readonly RequestOption[] | undefined;
  /** The tool a permission request asks about, drawn as its Chat row opened to the change (decision 0106). */
  tool?: ChatTool | undefined;
  /** Answered somewhere else: says who answered and what, and offers nothing to press (decision 0092). */
  settled?: RequestSettled | undefined;
  /** Invoked when a key or option is pressed: receives the key name to send to the terminal (`1`, `enter`, `esc`, or option `key`). */
  onKey: (key: string) => void;
  /** "Open in terminal": switches back to terminal view. */
  onTerminal: () => void;
}

const KEYCAP =
  "grid size-5 flex-none place-items-center rounded-inner bg-fill-regular font-mono text-caption text-fg-muted";

/**
 * Desktop request (RequestCard board `platform=desk`, decisions 0031, 0116, 0117): sits inside the Chat composer above
 * its text field, which draws the frame. Options are rows with their key in a keycap; the first holds keyboard focus
 * (`›`), arrows move it and 1-9 pick. Never infers or highlights a recommended option.
 */
function RequestCard({
  waitedSince,
  now,
  question,
  tail,
  options,
  tool,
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
  return (
    <section
      {...props}
      aria-label="Waiting for reply"
      data-slot="request-card"
      data-request-mode={options ? "options" : "keys"}
      className={cn("flex flex-col gap-2 font-sans text-fg", className)}
    >
      <div className="flex items-center gap-2 px-1 text-label">
        <svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.25 flex-none text-fg-muted">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="8" cy="8" r="2.4" fill="currentColor" />
        </svg>
        <span className="font-medium text-fg-muted">
          {waited ? `Waiting for reply · ${waited}` : "Waiting for reply"}
        </span>
      </div>
      <p className="m-0 px-1 text-body-lg leading-5.5 font-medium">{question}</p>
      {tool && <ChatToolRow tool={tool} />}
      {options ? (
        <RequestOptions options={options} onKey={onKey} />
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
            <button
              type="button"
              onClick={onTerminal}
              className="-mr-1 h-6.5 cursor-pointer rounded-capsule border-0 bg-transparent px-2 text-label font-medium text-accent hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
            >
              Open in terminal
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * The options as rows (decision 0117). The focused one is marked with fill-hover and `›`; it starts on the first, and
 * takes the keyboard when the request arrives while the keyboard is already in this thread, so a pane in the
 * background never takes focus. Arrows move it, 1-9 pick the nth option, Enter picks the focused one.
 */
function RequestOptions({
  options,
  onKey,
}: {
  options: readonly RequestOption[];
  onKey: (key: string) => void;
}) {
  const [focused, setFocused] = useState(0);
  const group = useRef<HTMLDivElement>(null);
  const rows = () => [...(group.current?.querySelectorAll("button") ?? [])];
  useEffect(() => {
    const thread = group.current?.closest("[data-slot=chat-thread]");
    if (thread?.contains(document.activeElement)) rows()[0]?.focus();
  }, []);

  function onKeyDown(event: React.KeyboardEvent) {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      event.preventDefault();
      rows()[(focused + step + options.length) % options.length]?.focus();
      return;
    }
    const picked = /^[1-9]$/.test(event.key) ? options[Number(event.key) - 1] : undefined;
    if (!picked) return;
    event.preventDefault();
    onKey(picked.key);
  }

  return (
    <div
      ref={group}
      role="group"
      aria-label="Options"
      onKeyDown={onKeyDown}
      className="flex flex-col gap-1.5"
    >
      {options.map((option, index) => (
        <button
          key={option.key}
          type="button"
          tabIndex={index === focused ? 0 : -1}
          onFocus={() => setFocused(index)}
          onClick={() => onKey(option.key)}
          className={cn(
            "flex h-8 w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-1 text-left text-body-lg text-fg hover:bg-fill-hover focus-visible:outline-none",
            index === focused && "bg-fill-hover",
          )}
        >
          <span aria-hidden="true" className="w-2 flex-none font-semibold text-fg-muted">
            {index === focused ? "›" : ""}
          </span>
          <span className={KEYCAP}>{option.key}</span>{" "}
          <span className="min-w-0 flex-1 truncate">{option.text}</span>
        </button>
      ))}
    </div>
  );
}

/** The terminal's last lines on its own surface, blank lines at either end dropped; nothing when there are none. */
function TerminalTail({ lines }: { lines: readonly string[] | undefined }) {
  const first = lines?.findIndex((line) => line.trim() !== "") ?? -1;
  if (!lines || first < 0) return null;
  const last = lines.findLastIndex((line) => line.trim() !== "");
  return (
    <pre
      aria-label="Terminal"
      {...thinScrollPointer}
      className="thin-scroll m-0 max-h-48 overflow-auto rounded-row bg-surface-terminal px-2.5 py-2 font-mono text-caption leading-4 whitespace-pre text-fg-terminal"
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
      <p className="m-0 px-1 text-body-lg leading-5.5 font-medium text-fg-muted">{question}</p>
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
export type { RequestCardProps, RequestOption, RequestSettled };
