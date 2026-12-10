import type { ChatTool } from "@sigo/conversations/headless";
import { CircleCheck } from "lucide-react";
import type * as React from "react";

import { ChatToolRow } from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";
import { waitedLabel } from "./lib/waited.ts";
import { StatusDot } from "./status-badge.tsx";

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
  /** Number of other terminals waiting for you; hides "N more need you ⌘J" when 0. */
  others: number;
  /** Options emitted by core; switches to options mode (full-row option buttons) when provided, otherwise key mode (`1`-`3`, `⏎`, `esc`). */
  options?: readonly RequestOption[] | undefined;
  /** The tool a permission request asks about, drawn as its Chat row opened to the change (decision 0104). */
  tool?: ChatTool | undefined;
  /** Answered somewhere else: the card turns neutral, says who answered and what, and offers nothing to press (decision 0092). */
  settled?: RequestSettled | undefined;
  /** Invoked when a key or option is pressed: receives the key name to send to the terminal (`1`, `enter`, `esc`, or option `key`). */
  onKey: (key: string) => void;
  /** "Handle in terminal": switches back to terminal view. */
  onTerminal: () => void;
}

/**
 * Desktop request card (RequestCard board `platform=desk`, decision 0031): pinned above the chat composer when the terminal
 * is blocked, with amber tint and ring indicating Needs you. Never infers or highlights options in any mode.
 */
function RequestCard({
  waitedSince,
  now,
  question,
  others,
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
      className={cn(
        "flex flex-col gap-2 rounded-card bg-status-attention-dim px-3 pt-2.5 pb-3 font-sans text-fg ring-1 ring-status-attention-ring",
        className,
      )}
    >
      <div className="flex items-center gap-2 text-label">
        <StatusDot status="attention" className="h-4 w-3.5" />
        <span className="font-medium text-status-attention">
          {waited ? `Waiting for reply · ${waited}` : "Waiting for reply"}
        </span>
        <span className="flex-1" />
        {others > 0 && (
          <>
            <span className="text-fg-muted">
              {others === 1 ? "1 more needs you" : `${others} more need you`}
            </span>
            {/* Board uses fg-muted; over fill-regular + status-attention-dim dark contrast is 4.21:1, so use fg for WCAG AA. */}
            <kbd className="inline-flex h-5 items-center rounded-capsule bg-fill-regular px-2 font-sans text-caption text-fg">
              ⌘J
            </kbd>
          </>
        )}
      </div>
      <p className="m-0 text-body leading-5 font-medium text-fg">{question}</p>
      {tool && <ChatToolRow tool={tool} />}
      {options ? (
        <div role="group" aria-label="Options" className="flex flex-col gap-1.5">
          {options.map((option) => (
            <button
              key={option.key}
              type="button"
              onClick={() => onKey(option.key)}
              className={cn(
                REPLY_BUTTON,
                "flex h-8 w-full items-center gap-2.5 px-3.5 text-left text-body",
              )}
            >
              <span className="font-mono text-caption text-fg-subtle">{option.key}</span>{" "}
              <span className="min-w-0 flex-1 truncate">{option.text}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {REQUEST_KEYS.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-label={item.label}
              onClick={() => onKey(item.key)}
              className={cn(REPLY_BUTTON, "h-6.5 min-w-7 px-2 font-mono text-label font-medium")}
            >
              {item.glyph}
            </button>
          ))}
          {/* Board uses fg-subtle; on the amber tint dark contrast is only 4.0, so use fg-muted. */}
          <span className="ml-1 text-label text-fg-muted">Keys go directly to the terminal</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={onTerminal}
            className="h-6.5 cursor-pointer rounded-capsule px-3 text-label font-medium text-accent hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          >
            Handle in terminal
          </button>
        </div>
      )}
    </section>
  );
}

/** The card after another device or the terminal answered: neutral surface, who answered, the dimmed question, and the answer. */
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
      className={cn(
        "flex flex-col gap-2 rounded-card bg-fill-faint px-3 pt-2.5 pb-3 font-sans text-fg ring-1 ring-line-hair",
        className,
      )}
    >
      <div role="status" className="flex items-center gap-2 text-label text-fg-muted">
        <CircleCheck
          aria-hidden="true"
          size={13}
          strokeWidth={1.8}
          className="flex-none text-status-done"
        />
        {device ? `Answered on ${device} · just now` : "Answered in the terminal"}
      </div>
      {/* Board dims the question to fg-subtle; on fill-faint that reads 4.45:1 in dark (WCAG 1.4.3), so fg-muted. */}
      <p className="m-0 text-body leading-5 font-medium text-fg-muted">{question}</p>
      {answer && (
        <p className="m-0 flex items-center gap-2.5 text-body leading-5 text-fg">
          {glyph && <span className="font-mono text-caption text-fg-muted">{glyph}</span>}
          {text && <span className="min-w-0 truncate">{text}</span>}
        </p>
      )}
    </section>
  );
}

/** Shared by key and option buttons: floating `surface-popover` capsule with `elevation-rest` and hairline ring. */
const REPLY_BUTTON =
  "cursor-pointer rounded-capsule border-0 bg-surface-popover text-fg shadow-rest ring-[0.5px] ring-line-hair hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none";

export { RequestCard };
export type { RequestCardProps, RequestOption, RequestSettled };
