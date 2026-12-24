import type { TerminalReference } from "@sigo/terminals/contract";
import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

// What lies over the panes to be looked at (decisions 0081, 0083 and 0187). There is one at a time,
// on every page of the shell: opening another one replaces it. It is never stored, because it names files.

/** A file by its absolute path on its computer. */
export interface FileReference {
  readonly environmentId: string;
  readonly coreId: string;
  readonly path: string;
}

export interface FilePeekTarget {
  readonly kind: "file";
  readonly reference: FileReference;
  /** The line that a link names, from 1. */
  readonly line?: number | undefined;
  /** Opens at what changed instead of the whole file. */
  readonly changes?: boolean | undefined;
}

export interface TerminalPeekTarget {
  readonly kind: "terminal";
  readonly reference: TerminalReference;
}

/** All changes in the folder that Files shows, one file under the other. */
export interface ChangesTarget {
  readonly kind: "changes";
  /** The changed file to start at, by its path in the folder. */
  readonly path?: string | undefined;
}

export type PeekTarget = FilePeekTarget | TerminalPeekTarget | ChangesTarget;

export interface PeekSlot {
  readonly target: PeekTarget | undefined;
  readonly open: (target: PeekTarget) => void;
  /** Gives the keyboard back to where it was before the peek, unless the person moved it. */
  readonly close: () => void;
  /** Closes what is open, if anything, then runs what goes on once the panes take the keyboard again. */
  readonly closeThen: (run: () => void) => void;
}

const PeekContext = createContext<PeekSlot | undefined>(undefined);

export function usePeek(): PeekSlot {
  const slot = use(PeekContext);
  if (!slot) throw new Error("A peek needs the PeekProvider of the shell.");
  return slot;
}

/** The input of the focused pane, for a peek whose opener is gone, such as a row of a menu. */
const focusedPane = () =>
  [
    ...document.querySelectorAll<HTMLElement>('[data-slot="pane"][data-focused="true"] textarea'),
  ].find((input) => !input.closest("[hidden]"));

export function PeekProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<PeekTarget>();
  const opener = useRef<Element | null>(null);
  const afterClose = useRef<() => void>(undefined);
  const isOpen = target !== undefined;
  /** The same for what runs later than the render that made it. */
  const showing = useRef(false);
  useEffect(() => {
    if (!isOpen) return;
    // After the sheet has left the page, and the panes under it take the keyboard again.
    return () => {
      const run = afterClose.current;
      afterClose.current = undefined;
      run?.();
      const { activeElement } = document;
      if (activeElement && activeElement !== document.body) return;
      const back = opener.current;
      opener.current = null;
      if (back instanceof HTMLElement && back.isConnected && back !== document.body)
        back.focus({ preventScroll: true });
      else focusedPane()?.focus({ preventScroll: true });
    };
  }, [isOpen]);
  const close = () => {
    showing.current = false;
    setTarget(undefined);
  };
  const slot: PeekSlot = {
    target,
    open(next) {
      if (!showing.current) opener.current = document.activeElement;
      showing.current = true;
      setTarget(next);
    },
    close,
    closeThen(run) {
      if (showing.current) afterClose.current = run;
      const nothing = !showing.current;
      // The keyboard goes back with the sheet, also when nobody pressed a key right now.
      flushSync(close);
      if (nothing) run();
    },
  };
  return <PeekContext value={slot}>{children}</PeekContext>;
}
