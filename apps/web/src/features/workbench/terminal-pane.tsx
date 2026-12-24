import { DESKTOP_TERMINAL_EXIT, matchesTerminalExit } from "@sigo/keymap";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import {
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../ui/index.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { useNamedFiles } from "../files/terminal-files.ts";
import {
  isApple,
  isForwardedHostKey,
  terminalKeyPolicy,
  useShortcut,
} from "../keyboard/shortcuts.ts";
import { useAppearance, useResolvedTheme } from "../settings/appearance.ts";
import { currentTerminalPalette, terminalFontFamily } from "../settings/terminal-appearance.ts";
import { readTerminalExit } from "../settings/terminal-keyboard-preferences.ts";
import { TerminalImageStatus } from "./terminal-image-status.tsx";
import type { KeyPolicy } from "./terminal-input.ts";
import { acceptInserts } from "./terminal-inserts.ts";
import type { WaitCause } from "./terminal-reconnect.ts";
import { TerminalSearchBar } from "./terminal-search-bar.tsx";
import type { TerminalProblem, TerminalSessionState } from "./terminal-session-state.ts";
import { createTerminalSession, type TerminalSession } from "./terminal-session.ts";
import type { TerminalLook } from "./terminal-surface.ts";
import { useTerminalLeft } from "./use-terminal-left.ts";

const PROBLEMS: Record<TerminalProblem, { title: string; detail: string; retry: boolean }> = {
  unsupported: {
    title: "This browser cannot show terminals",
    detail:
      "Terminals need WebGPU or WebGL2. Use a current version of Chrome or Edge with hardware acceleration on, or open the terminal in the Sigo Desktop app.",
    retry: false,
  },
  "update-required": {
    title: "Update Sigo to open this terminal",
    detail:
      "This page and the computer run different versions. Reload the page, and update Sigo on the computer if this message stays.",
    retry: false,
  },
  ended: {
    title: "This terminal has ended",
    detail: "Its program exited on the computer. Choose another terminal.",
    retry: false,
  },
  refused: {
    title: "This browser lost access to this computer",
    detail:
      "The computer removed this browser, or it is no longer in your account. Open My computers to connect it again. Your program is still running.",
    retry: true,
  },
  unavailable: {
    title: "This terminal is not available",
    detail: "The computer has no terminal at this address, or this browser may not open it.",
    retry: true,
  },
  limit: {
    title: "Too many terminals are open",
    detail: "Close a terminal in another tab or device, then try again.",
    retry: true,
  },
  engine: {
    title: "The terminal could not be drawn",
    detail: "The graphics engine did not start. Your program is still running on the computer.",
    retry: true,
  },
};

const rgb = (hex: string) => Number.parseInt(hex.slice(1), 16);

function useTerminalLook(): TerminalLook {
  const appearance = useAppearance();
  const palette = currentTerminalPalette(appearance, useResolvedTheme());
  return {
    fontFamily: terminalFontFamily(appearance.terminalFont),
    fontSize: appearance.terminalFontSize,
    foreground: rgb(palette.foreground),
    background: rgb(palette.background),
    cursor: rgb(palette.foreground),
    palette: palette.ansi.map(rgb),
  };
}

function Problem({ problem, onRetry }: { problem: TerminalProblem; onRetry: () => void }) {
  const { title, detail, retry } = PROBLEMS[problem];
  return (
    <Empty role="alert">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{detail}</EmptyDescription>
      </EmptyHeader>
      {retry && (
        <EmptyContent>
          <Button type="button" variant="primary" onClick={onRetry}>
            Try again
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}

const keys: KeyPolicy = {
  mac: isApple,
  lineEdit: terminalKeyPolicy.legacyEdit,
  forwarded: isForwardedHostKey,
  optionMode: terminalKeyPolicy.optionMode,
  optionSideObserved: terminalKeyPolicy.optionSideObserved,
  leaves: (event) =>
    matchesTerminalExit(event, DESKTOP_TERMINAL_EXIT) ||
    matchesTerminalExit(event, readTerminalExit("web") ?? DESKTOP_TERMINAL_EXIT),
};

const WAITING: Record<WaitCause, string> = {
  unknown: "Reconnecting…",
  offline: "Computer offline",
  approval: "Waiting for approval on the computer",
};

function linkStatus({ link, controlled, restoring }: TerminalSessionState): string | undefined {
  if (link.kind === "stopped" || link.kind === "lost") return undefined;
  if (link.kind === "reconnecting") return WAITING[link.cause];
  if (link.kind === "connecting") return "Connecting…";
  if (link.kind === "paused") return "Paused while this page is hidden";
  if (restoring) return "Restoring control…";
  return controlled ? undefined : "Observing";
}

function holderNote(state: TerminalSessionState): string | undefined {
  const { holder, justTyped, link, restoring } = state;
  // Who types while this page is away is unknown, and its own lost connection is nobody else.
  if (!holder || restoring || link.kind !== "live") return undefined;
  return justTyped ? `${holder} just typed` : `${holder} has control`;
}

function lostInputNote({ inputCutOff, notSent }: TerminalSessionState): string | undefined {
  if (notSent) return "Typed while disconnected, not sent";
  return inputCutOff ? "Your last input was cut off" : undefined;
}

/** The capsules of the TerminalViewport board: the edge of the history, and the way back. */
function ViewportCapsules({ session }: { session: TerminalSession }) {
  const state = useStore(session.store, (current) => current);
  const boundary = state.trimmed
    ? "Earlier output exceeded retention limit"
    : "Earliest available output";
  return (
    <>
      {state.atEarliest && !state.atLatest && (
        <div
          role="status"
          className="ring-hairline pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-capsule bg-surface-popover px-2.5 py-1 text-label text-fg shadow-rest ring-line-hair"
        >
          {boundary}
        </div>
      )}
      {!state.atLatest && (
        <Button
          type="button"
          variant="secondary"
          size="small"
          className="absolute right-3 bottom-3"
          onClick={session.scrollToLatest}
        >
          Back to latest
        </Button>
      )}
    </>
  );
}

/** What a page adds to a terminal pane. */
export interface TerminalPaneSlots {
  /** Buttons at the end of the title row. */
  readonly actions?: ReactNode;
  /** False for a pane behind the tab in front: it stays connected and gives up control. */
  readonly shown?: boolean;
  /** False for a pane beside the focused one: coming back into view does not give it the keyboard. */
  readonly focused?: boolean;
  /** A divider is moving: the program gets the new size when it stops. */
  readonly held?: boolean;
  /** The person just created this terminal: it takes the keyboard and control. */
  readonly fresh?: boolean;
  /** Shown instead of the terminal, which stays mounted and connected under it, out of reach. */
  readonly overlay?: ReactNode;
}

/** While Chat covers the terminal, a path goes into its message, where the cursor is. */
function insertInMessage(pane: HTMLElement | null, text: string): boolean {
  const field = pane?.querySelector<HTMLTextAreaElement>('[data-slot="terminal-overlay"] textarea');
  if (!field || field.disabled) return false;
  const { selectionStart, selectionEnd, value } = field;
  const joined = selectionStart > 0 && !/\s/.test(value.charAt(selectionStart - 1));
  field.focus({ preventScroll: true });
  field.setRangeText(joined ? ` ${text}` : text, selectionStart, selectionEnd, "end");
  // The field belongs to React, which hears of a change only by its event.
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  return true;
}

function TerminalView({
  session,
  reference,
  title,
  actions,
  overlay,
  shown = true,
  focused = true,
  held = false,
  fresh = false,
}: { session: TerminalSession; reference: TerminalReference; title: string } & TerminalPaneSlots) {
  const { attach, setShown, setHeld } = session;
  const link = useStore(session.store, (state) => state.link);
  const status = useStore(session.store, linkStatus);
  const note = useStore(session.store, holderNote);
  const lostInput = useStore(session.store, lostInputNote);
  const search = useStore(session.store, (state) => state.search);
  const section = useRef<HTMLElement>(null);
  const { left, onFocus, onBlur } = useTerminalLeft();
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (host.current && input.current) return attach({ host: host.current, input: input.current });
    return undefined;
  }, [attach]);
  useEffect(() => {
    if (fresh) input.current?.focus({ preventScroll: true });
  }, [fresh]);
  useEffect(() => {
    if (setShown(shown) && focused) input.current?.focus({ preventScroll: true });
  }, [setShown, shown, focused]);
  useEffect(() => setHeld(held), [setHeld, held]);
  const insert = useEffectEvent((text: string) => {
    if (overlay) return insertInMessage(section.current, text);
    if (link.kind !== "live") return false;
    session.insert(text);
    input.current?.focus({ preventScroll: true });
    return true;
  });
  const { environmentId, coreId, terminalId } = reference;
  useEffect(
    () => acceptInserts({ environmentId, coreId, terminalId }, (text) => insert(text)),
    [environmentId, coreId, terminalId],
  );
  const retryNow = () => {
    session.retry();
    // The button goes away; the keys belong to the terminal.
    input.current?.focus({ preventScroll: true });
  };
  useShortcut("terminal-search", () => search?.open(), {
    available: shown && search !== undefined,
    viewport: section,
  });
  return (
    <section
      ref={section}
      aria-label={title}
      data-slot="terminal-page"
      className="flex min-h-0 min-w-0 flex-1 flex-col text-fg"
    >
      <div className="flex h-8 flex-none items-center gap-2 border-b border-line-hair px-3.5 text-body">
        <h1
          data-slot="pane-title"
          className={cn(
            "m-0 min-w-0 truncate text-body font-semibold",
            !focused && "text-fg-muted",
          )}
        >
          {title}
        </h1>
        {status && (
          <span role="status" className="flex-none text-label text-fg-muted">
            {status}
          </span>
        )}
        {note && <span className="min-w-0 truncate text-label text-fg-subtle">{note}</span>}
        {link.kind === "reconnecting" && (
          <Button type="button" variant="secondary" size="small" onClick={retryNow}>
            Retry now
          </Button>
        )}
        {lostInput && (
          <span role="status" className="flex-none text-label text-fg-muted">
            {lostInput}
          </span>
        )}
        {actions && <div className="ms-auto flex flex-none items-center gap-1">{actions}</div>}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div inert={Boolean(overlay)} className="flex min-h-0 flex-1 flex-col">
          {link.kind === "stopped" && <Problem problem={link.problem} onRetry={session.retry} />}
          {/* Kept mounted while stopped: the session starts again in the same container. */}
          <div
            hidden={link.kind === "stopped"}
            className="relative flex min-h-0 flex-1 bg-surface-terminal p-2 [&[hidden]]:hidden"
          >
            <div
              ref={host}
              role="region"
              aria-label="Terminal screen"
              // A focusable region scrolls with the keyboard.
              tabIndex={0}
              onFocus={onFocus}
              onBlur={onBlur}
              data-slot="terminal-viewport"
              className="min-w-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
            />
            {/* Invisible, and moved to the cursor: input methods open their window next to it. */}
            <textarea
              ref={input}
              aria-label="Terminal input"
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className="pointer-events-none absolute top-0 left-0 m-0 resize-none overflow-hidden border-0 bg-transparent p-0 whitespace-nowrap text-transparent caret-transparent opacity-0 outline-none"
            />
            <ViewportCapsules session={session} />
            <TerminalImageStatus session={session} />
            {/* Always there, so that a screen reader hears what appears in it. */}
            <div
              role="status"
              className="pointer-events-none absolute inset-x-3 bottom-3 z-1 flex justify-center"
            >
              {left && (
                <span className="rounded-card border border-line-overlay bg-surface-popover px-4 py-2 text-body font-medium text-fg-on-popover shadow-overlay">
                  You left the terminal. Press Return to type in it again.
                </span>
              )}
            </div>
            {search && (
              <TerminalSearchBar
                search={search}
                onClosed={() => input.current?.focus({ preventScroll: true })}
              />
            )}
          </div>
        </div>
        {overlay && (
          <div
            data-slot="terminal-overlay"
            className="absolute inset-0 flex flex-col bg-surface-card"
          >
            {overlay}
          </div>
        )}
      </div>
    </section>
  );
}

/** One live terminal of a computer. It opens Observing; a click, a key or a paste takes control. */
export function TerminalPane({
  reference,
  title,
  fresh = false,
  ...slots
}: {
  reference: TerminalReference;
  title: string;
} & TerminalPaneSlots) {
  const { client } = useEnvironmentContext();
  const look = useTerminalLook();
  const create = () => ({
    client,
    session: createTerminalSession({ client, reference, look, keys, take: fresh }),
  });
  const [current, setCurrent] = useState(create);
  // Signing out or reconnecting replaces the client; its streams end with it.
  if (current.client !== client) setCurrent(create());
  const { session } = current;
  useEffect(() => session.setLook(look), [session, look]);
  const files = useNamedFiles(reference)?.terminal;
  useEffect(() => session.setFiles(files), [session, files]);
  return (
    <TerminalView session={session} reference={reference} title={title} fresh={fresh} {...slots} />
  );
}
