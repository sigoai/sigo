import { createStore, type ManagedStore } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { TerminalFiles } from "../files/terminal-files.ts";
import { TerminalConnection } from "./terminal-connection.ts";
import type { KeyPolicy, TerminalElements } from "./terminal-input.ts";
import { INITIAL, type TerminalSessionState } from "./terminal-session-state.ts";
import type { TerminalLook } from "./terminal-surface.ts";

export interface TerminalSession {
  readonly store: ManagedStore<TerminalSessionState>;
  /** Show the terminal in a scroll container, and type through a textarea, until the returned function runs. */
  readonly attach: (elements: TerminalElements) => () => void;
  readonly setLook: (look: TerminalLook) => void;
  /** Makes the files that the output names into links. */
  readonly setFiles: (files: TerminalFiles | undefined) => void;
  /**
   * Whether the pane is in view. A hidden one stays connected and gives up control; one that had it
   * takes it back when it is shown, and then this returns true.
   */
  readonly setShown: (shown: boolean) => boolean;
  /** Give the terminal the keyboard. That alone takes no control. */
  readonly focus: () => void;
  /** Take control without typing, for a terminal that the person opens to type in. */
  readonly take: () => void;
  /** While held, a new size of the pane waits: the program gets only the last one. */
  readonly setHeld: (held: boolean) => void;
  readonly scrollToLatest: () => void;
  /** Paste text at the cursor. It takes control, and never lands inside another paste. */
  readonly insert: (text: string) => void;
  readonly images: {
    readonly insert: (file: File) => void;
    readonly cancel: () => void;
    /** Hide the notice about an image that did not arrive. */
    readonly dismiss: () => void;
  };
  /** Start again after a problem. While the page reconnects, try now. */
  readonly retry: () => void;
}

export function createTerminalSession(options: {
  client: Pick<EnvironmentClient, "channel">;
  reference: TerminalReference;
  look: TerminalLook;
  keys: KeyPolicy;
  /** The person just created this terminal, so it is theirs to type in without a click. */
  take?: boolean;
}): TerminalSession {
  const store = createStore<TerminalSessionState>(() => INITIAL);
  let { look } = options;
  let files: TerminalFiles | undefined;
  let elements: TerminalElements | undefined;
  let view: TerminalConnection | undefined;
  let shown = true;
  const { take = false } = options;

  function start() {
    view?.dispose();
    view = undefined;
    if (!elements) return;
    store.setState(INITIAL, true);
    view = new TerminalConnection({
      ...options,
      elements,
      look,
      store,
      shown,
      take,
      files: () => files,
    });
  }
  return {
    store,
    attach(next) {
      elements = next;
      start();
      return () => {
        elements = undefined;
        start();
      };
    },
    setLook(next) {
      look = next;
      view?.surface?.setLook(next);
    },
    setFiles(next) {
      files = next;
    },
    setShown(next) {
      if (shown === next) return false;
      shown = next;
      return view?.setShown(next) ?? false;
    },
    focus: () => elements?.input.focus({ preventScroll: true }),
    take: () => view?.take(),
    setHeld: (held) => view?.grid.hold(held),
    scrollToLatest: () => view?.surface?.scrollToLatest(),
    insert: (text) => view?.insert(text),
    images: {
      insert: (file) => view?.images?.add([file], "clipboard"),
      cancel: () => view?.images?.cancel(),
      dismiss: () => store.setState({ imageNotice: undefined }),
    },
    retry: () => (view?.waiting ? view.tryNow() : start()),
  };
}
