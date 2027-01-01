import { DESKTOP_TERMINAL_EXIT, matchesTerminalExit } from "@sigo/keymap";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useRef, useState, type RefObject } from "react";

import {
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  NoticeCard,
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
import { TerminalSearchBar } from "./terminal-search-bar.tsx";
import type { TerminalProblem } from "./terminal-session-state.ts";
import { createTerminalSession, type TerminalSession } from "./terminal-session.ts";
import { TerminalOffline } from "./terminal-status.tsx";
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
      "The computer removed this browser, or it is no longer in your account. Check Settings > Devices, then reconnect from the sidebar. Your program is still running.",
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

function useTerminalLook(size: number | undefined): TerminalLook {
  const appearance = useAppearance();
  const palette = currentTerminalPalette(appearance, useResolvedTheme());
  return {
    fontFamily: terminalFontFamily(appearance.terminalFont),
    fontSize: size ?? appearance.terminalFontSize,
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

/**
 * The session of a terminal that a component shows. `take`: the person opened it to type in it, so it
 * does not wait Observing for the first key.
 */
export function useTerminalSession(
  reference: TerminalReference,
  take: boolean,
  size?: number,
): TerminalSession {
  const { client } = useEnvironmentContext();
  const look = useTerminalLook(size);
  const create = () => ({
    client,
    session: createTerminalSession({ client, reference, look, keys, take }),
  });
  const [current, setCurrent] = useState(create);
  // Signing out or reconnecting replaces the client; its streams end with it.
  if (current.client !== client) setCurrent(create());
  const { session } = current;
  useEffect(() => session.setLook(look), [session, look]);
  const files = useNamedFiles(reference)?.terminal;
  useEffect(() => session.setFiles(files), [session, files]);
  return session;
}

export interface TerminalScreenProps {
  /** False for a terminal behind something else: it stays connected and gives up control. */
  readonly shown?: boolean | undefined;
  /** False for a pane beside the focused one: coming back into view does not give it the keyboard. */
  readonly focused?: boolean | undefined;
  /** A divider is moving: the program gets the new size when it stops. */
  readonly held?: boolean | undefined;
  /** The person just created this terminal: it takes the keyboard. */
  readonly fresh?: boolean | undefined;
  /** Something lies over the screen, which is out of reach meanwhile. */
  readonly covered?: boolean | undefined;
}

/** The screen of a terminal with its input, search and notices. */
export function TerminalScreen({
  session,
  frame,
  shown = true,
  focused = true,
  held = false,
  fresh = false,
  covered = false,
}: {
  session: TerminalSession;
  /** Around the screen and its title row: search opens from everywhere in it. */
  frame: RefObject<HTMLElement | null>;
} & TerminalScreenProps) {
  const { attach, setShown, setHeld } = session;
  const link = useStore(session.store, (state) => state.link);
  const search = useStore(session.store, (state) => state.search);
  const offline = link.kind === "reconnecting" && link.cause === "offline";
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
  useShortcut("terminal-search", () => search?.open(), {
    available: shown && search !== undefined,
    viewport: frame,
  });
  return (
    <div inert={covered} className="flex min-h-0 flex-1 flex-col">
      {link.kind === "stopped" && <Problem problem={link.problem} onRetry={session.retry} />}
      {/* Kept mounted while stopped: the session starts again in the same container. */}
      <div
        hidden={link.kind === "stopped"}
        className={cn(
          "relative flex min-h-0 flex-1 bg-surface-terminal p-2 [&[hidden]]:hidden",
          offline && "opacity-60 grayscale",
        )}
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
          {left && <NoticeCard text="You left the terminal. Press Return to type in it again." />}
        </div>
        {search && <TerminalSearchBar search={search} onClosed={session.focus} />}
      </div>
      {offline && <TerminalOffline session={session} />}
    </div>
  );
}
