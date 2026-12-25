import { createStore, type ManagedStore } from "@sigo/state";
import {
  sameTerminalReference,
  type ScratchSummonReceipt,
  type ScratchSummonTarget,
  type TerminalReference,
} from "@sigo/terminals/contract";

// The Scratch terminal of a core on this page (decision 0113). The computer has one shell for each
// Files root and finds or starts it; this is only which one the page shows, and whether it does.

/** Where the focus is. Its Files root, which the computer finds, has the Scratch. */
export interface ScratchRoot {
  /** Changes when the root may have changed: with the pane, or with the folder of its shell. */
  readonly key: string;
  readonly target: ScratchSummonTarget;
}

export interface ScratchState {
  readonly open: boolean;
  /** As high as the panes. */
  readonly zoomed: boolean;
  /** Kept while hidden, so that it is there at once when it opens again. */
  readonly session: ScratchSummonReceipt | undefined;
  readonly phase: "ready" | "opening" | "failed";
  /** The person opened it to type in it. One that only followed the focus leaves the keyboard alone. */
  readonly takes: boolean;
}

export interface ScratchCalls {
  readonly summon: (
    target: ScratchSummonTarget,
    signal: AbortSignal,
  ) => Promise<ScratchSummonReceipt>;
  /** Forget a shell that exited. */
  readonly remove: (reference: TerminalReference) => Promise<void>;
}

const CLOSED: ScratchState = {
  open: false,
  zoomed: false,
  session: undefined,
  phase: "ready",
  takes: false,
};

export class Scratch {
  readonly store: ManagedStore<ScratchState> = createStore<ScratchState>(() => CLOSED);
  readonly #calls: ScratchCalls;
  /** The root of `session`, or the one that is being asked for. */
  #root: ScratchRoot | undefined;
  #asking: AbortController | undefined;

  constructor(calls: ScratchCalls) {
    this.#calls = calls;
  }

  readonly open = (root: ScratchRoot): void => {
    const { session } = this.store.getState();
    const kept = this.#root?.key === root.key ? session : undefined;
    this.store.setState({
      open: true,
      zoomed: false,
      session: kept,
      phase: "ready",
      takes: true,
    });
    if (!kept) this.#summon(root);
  };

  /** The focus went to another pane. An open sheet goes with it. */
  readonly follow = (root: ScratchRoot): void => {
    const { open, session } = this.store.getState();
    if (!open || this.#root?.key === root.key) return;
    if (session) this.store.setState({ takes: false });
    this.#summon(root);
  };

  readonly hide = (): void => {
    if (this.#asking) {
      // What it shows, if anything, belongs to another root than the one it was going to.
      this.#asking.abort();
      this.#asking = undefined;
      this.#root = undefined;
    }
    this.store.setState({ open: false, phase: "ready", takes: false });
  };

  readonly toggleZoom = (): void => {
    this.store.setState(({ zoomed }) => ({ zoomed: !zoomed }));
  };

  /** Something opened over the panes, which it would cover. */
  readonly unzoom = (): void => {
    if (this.store.getState().zoomed) this.store.setState({ zoomed: false });
  };

  readonly retry = (): void => {
    if (this.#root) this.#summon(this.#root);
  };

  /** Its shell exited, here or on another device. */
  readonly ended = (reference: TerminalReference): void => {
    const { session } = this.store.getState();
    if (!session || !sameTerminalReference(session.reference, reference)) return;
    this.#forget();
    // The computer also removes an exited shell when it is asked for the next one.
    void this.#calls.remove(reference).catch(() => undefined);
  };

  /** It is a pane now, and the next Scratch of its root is a new shell. */
  readonly placed = (): void => this.#forget();

  readonly dispose = (): void => this.#asking?.abort();

  #forget(): void {
    this.#asking?.abort();
    this.#asking = undefined;
    this.#root = undefined;
    this.store.setState(CLOSED);
  }

  #summon(root: ScratchRoot): void {
    this.#asking?.abort();
    const asking = new AbortController();
    this.#asking = asking;
    this.#root = root;
    this.store.setState({ phase: "opening" });
    void this.#calls.summon(root.target, asking.signal).then(
      (receipt) => {
        if (asking.signal.aborted) return;
        this.#asking = undefined;
        this.store.setState(({ session }) => ({
          phase: "ready",
          session:
            session && sameTerminalReference(session.reference, receipt.reference)
              ? session
              : receipt,
        }));
      },
      () => {
        if (asking.signal.aborted) return;
        this.#asking = undefined;
        this.store.setState({ phase: "failed", session: undefined });
      },
    );
  }
}
