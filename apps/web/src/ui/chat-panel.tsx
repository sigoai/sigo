import type { ChatTerminal } from "@sigo/conversations/client";
import type { ChatPanel as Panel, ChatPanelKey, ChatSpan } from "@sigo/daemon-protocol";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
import { useState } from "react";
import type * as React from "react";

import { safeUrl } from "./code/reply-links.ts";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

const ARROWS = {
  up: { label: "Up", Icon: ArrowUp },
  down: { label: "Down", Icon: ArrowDown },
  left: { label: "Left", Icon: ArrowLeft },
  right: { label: "Right", Icon: ArrowRight },
} as const;
const isArrow = (key: string): key is keyof typeof ARROWS => key in ARROWS;

/** `ctrl+b` as it stands on a button. */
const keyName = (key: string) => (key === "enter" ? "⏎" : key.replace("+", " "));

const WORD =
  "flex h-7 flex-none cursor-pointer items-center justify-center gap-1.5 rounded-capsule border-0 px-3 text-label font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none";

/**
 * What an agent shows and Sigo cannot read as a question (ChatPanel board): its own screen, live, with a button for each
 * key it takes. `whole` stands in place of the messages.
 */
export function ChatPanel({
  chat,
  panel,
  agentName,
  title = panel.title,
  text = panel.text,
  whole = false,
}: {
  readonly chat: ChatTerminal;
  readonly panel: Panel;
  readonly agentName: string;
  readonly title?: string;
  readonly text?: string;
  readonly whole?: boolean;
}) {
  const [problem, setProblem] = useState("");
  const { screen, keys } = panel;
  const link = safeUrl(panel.link)?.href;
  const words = keys.filter(({ key }) => !isArrow(key));
  const arrows = keys.flatMap(({ key }) => (isArrow(key) ? [key] : []));
  const press = (key: string) => {
    setProblem("");
    void chat.press(panel.id, { key }).then((refusal) => setProblem(refusal?.text ?? ""));
  };
  return (
    <section
      aria-label={`${agentName} shows this`}
      className={cn("flex min-w-0 flex-col", whole && "min-h-0 flex-1")}
    >
      {(title || text) && (
        <div className="px-4.5 pt-4">
          {title && <p className="m-0 text-body-xl leading-5.5 font-semibold text-fg">{title}</p>}
          {text && <p className="m-0 mt-0.5 text-body leading-5 text-fg-muted">{text}</p>}
        </div>
      )}
      <div
        // Drawn again with every line the agent prints, so it is read when the person goes there, not announced.
        role="log"
        aria-live="off"
        aria-label={`The screen of ${agentName}`}
        tabIndex={0}
        {...thinScrollPointer}
        className={cn(
          "thin-scroll overflow-auto px-4.5 pt-4 pb-3 font-mono text-body-sm text-fg-terminal focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none focus-visible:ring-inset",
          // Reversed, the end of the screen stays in sight while lines are added, and scrolling back works.
          whole ? "flex min-h-0 flex-1 flex-col-reverse" : "max-h-67.5",
        )}
      >
        <div className="w-max min-w-full">
          {screen?.lines.map(({ spans }, line) => (
            <div
              // oxlint-disable-next-line react/no-array-index-key -- a line of a screen is its place on it
              key={line}
              className="relative min-h-4.5 whitespace-pre"
            >
              {spans.map((span, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- a span is its place in the line
                <span key={index} style={spanStyle(span)} className={spanClass(span)}>
                  {span.text}
                </span>
              ))}
              {line === screen.cursorLine && screen.cursorColumn >= 0 && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 h-4.5 w-[1ch] bg-fg/60"
                  style={{ left: `${screen.cursorColumn}ch` }}
                />
              )}
            </div>
          ))}
        </div>
      </div>
      {problem && (
        <p role="status" className="m-0 px-4.5 pb-2 text-body leading-5 text-danger">
          {problem}
        </p>
      )}
      {(link || keys.length > 0) && (
        <div
          role="toolbar"
          aria-label="Keys"
          className="flex flex-none flex-wrap items-center gap-1.5 pr-3 pb-3 pl-4.5"
        >
          {link && (
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(WORD, "bg-fill-primary text-fg-on-primary no-underline")}
            >
              Open sign-in page
            </a>
          )}
          {words.map((key) => (
            <WordKey key={key.key} panelKey={key} onPress={press} />
          ))}
          {arrows.length > 0 && (
            <div
              role="group"
              aria-label="Arrow keys"
              className="ml-1.5 flex flex-none rounded-capsule bg-fill-regular"
            >
              {arrows.map((key) => {
                const { label, Icon } = ARROWS[key];
                return (
                  <button
                    key={key}
                    type="button"
                    aria-label={label}
                    onClick={() => press(key)}
                    className="grid h-7 w-7.5 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
                  >
                    <Icon aria-hidden="true" className="size-3.5" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function WordKey({
  panelKey: { key, label },
  onPress,
}: {
  readonly panelKey: ChatPanelKey;
  readonly onPress: (key: string) => void;
}) {
  return (
    <button
      type="button"
      aria-label={label ? undefined : `Key ${keyName(key)}`}
      onClick={() => onPress(key)}
      className={cn(WORD, "bg-fill-regular text-fg hover:bg-fill-strong")}
    >
      {label}
      <span aria-hidden="true" className="font-normal text-fg-subtle">
        {keyName(key)}
      </span>
    </button>
  );
}

const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;

/** The agent's own colors; without one, the terminal theme's. */
function spanStyle({ color, background, inverse }: ChatSpan): React.CSSProperties | undefined {
  const ink = color === undefined ? undefined : hex(color);
  const ground = background === undefined ? undefined : hex(background);
  if (inverse)
    return { color: ground ?? "var(--surface-popover)", background: ink ?? "var(--fg-terminal)" };
  return ink || ground ? { color: ink, background: ground } : undefined;
}

function spanClass({ color, bold, dim, underline }: ChatSpan): string {
  return cn(
    bold && "font-medium",
    dim && (color === undefined ? "text-fg-terminal-dim" : "opacity-70"),
    underline && "underline",
  );
}

/** The panel key that a key press names, for the message field, which passes them on while it is empty. */
export function panelKeyOf(event: React.KeyboardEvent): string {
  const names: Record<string, string> = {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    Escape: "esc",
    Enter: "enter",
    Tab: "tab",
    " ": "space",
  };
  const name = names[event.key] ?? event.key.toLowerCase();
  if (event.metaKey || event.altKey) return "";
  if (event.ctrlKey) return `ctrl+${name}`;
  return event.shiftKey ? `shift+${name}` : name;
}
