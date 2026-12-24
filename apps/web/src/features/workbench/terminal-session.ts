import { createStore, type ManagedStore } from "@sigo/state";
import {
  loadBindings,
  preferredBackend,
  type Bindings,
  type RendererBackend,
  type TerminalAction,
  type TerminalMachine,
} from "@sigo/terminal-engine/bindings";
import {
  createClientInstanceId,
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  type ControlRecord,
  type TerminalReference,
  type UnmountReason,
} from "@sigo/terminals/contract";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { StreamCloseReason } from "../environment/stream-channel-transports.ts";
import { EarlyInput } from "./early-input.ts";
import { holderName } from "./holder-name.ts";
import { END_OF_PASTE } from "./input-uplink.ts";
import { JustTyped } from "./just-typed.ts";
import { runsTerminals } from "./runs-terminals.ts";
import {
  TerminalInput,
  typedBytes,
  type KeyPolicy,
  type TerminalElements,
} from "./terminal-input.ts";
import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";
import { Reconnect, refusedStream } from "./terminal-reconnect.ts";
import {
  INITIAL,
  unmountProblem,
  type TerminalProblem,
  type TerminalSessionState,
} from "./terminal-session-state.ts";
import { TerminalSurface, type TerminalGrid, type TerminalLook } from "./terminal-surface.ts";

export interface TerminalSession {
  readonly store: ManagedStore<TerminalSessionState>;
  /** Show the terminal in a scroll container, and type through a textarea, until the returned function runs. */
  readonly attach: (elements: TerminalElements) => () => void;
  readonly setLook: (look: TerminalLook) => void;
  /**
   * Whether the pane is in view. A hidden one stays connected and gives up control; one that had it
   * takes it back when it is shown, and then this returns true.
   */
  readonly setShown: (shown: boolean) => boolean;
  readonly scrollToLatest: () => void;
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
  let elements: TerminalElements | undefined;
  let view: TerminalConnection | undefined;
  let shown = true;
  const { take = false } = options;

  function start() {
    view?.dispose();
    view = undefined;
    if (!elements) return;
    store.setState(INITIAL, true);
    view = new TerminalConnection({ ...options, elements, look, store, shown, take });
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
    setShown(next) {
      if (shown === next) return false;
      shown = next;
      return view?.setShown(next) ?? false;
    },
    scrollToLatest: () => view?.surface?.scrollToLatest(),
    retry: () => (view?.waiting ? view.tryNow() : start()),
  };
}

/** One attached terminal: its Worker, its control machine and the records stream they share. */
class TerminalConnection {
  surface: TerminalSurface | undefined;
  readonly #client: Pick<EnvironmentClient, "channel">;
  readonly #reference: TerminalReference;
  readonly #store: ManagedStore<TerminalSessionState>;
  readonly #elements: TerminalElements;
  readonly #keys: KeyPolicy;
  /** This pane: it keeps two tabs or panes of one browser apart when one returns to a terminal (ADR-0095). */
  readonly #instance = createClientInstanceId();
  readonly #take: boolean;
  readonly #abort = new AbortController();
  #shown: boolean;
  /** It had control when it was hidden. */
  #resumes = false;
  #worker: Worker | undefined;
  #machine: TerminalMachine | undefined;
  #bindings: Bindings | undefined;
  #input: TerminalInput | undefined;
  #opened = false;
  readonly #early = new EarlyInput();
  readonly #reconnect = new Reconnect((cause) =>
    this.#store.setState({ link: { kind: "reconnecting", cause } }),
  );
  #unfollow: (() => void) | undefined;
  /** The take that asks for the control this pane had before the stream was lost. */
  #resume: number | undefined;
  readonly #justTyped = new JustTyped((justTyped) => this.#update({ justTyped }));
  /** The program still waits for the end of a paste that was cut off. */
  #openPaste = false;
  /** The machine holds the end of that paste until this page has control. */
  #closingPaste = false;

  constructor(options: {
    client: Pick<EnvironmentClient, "channel">;
    reference: TerminalReference;
    elements: TerminalElements;
    keys: KeyPolicy;
    look: TerminalLook;
    store: ManagedStore<TerminalSessionState>;
    shown: boolean;
    take: boolean;
  }) {
    this.#client = options.client;
    this.#reference = options.reference;
    this.#store = options.store;
    this.#elements = options.elements;
    this.#keys = options.keys;
    this.#shown = options.shown;
    this.#take = options.take;
    void this.#start(options.look);
  }

  dispose(): void {
    this.#abort.abort();
    this.#reconnect.dispose();
    this.#unfollow?.();
    this.#justTyped.dispose();
    this.#input?.dispose();
    this.#input = undefined;
    // The Worker closes itself after it has told the channel, also when its parser did not load.
    this.#command({ kind: "close" });
    this.surface?.dispose();
    this.surface = undefined;
    this.#machine?.free();
    this.#machine = undefined;
  }

  setShown(shown: boolean): boolean {
    this.#shown = shown;
    if (!shown) this.#resumes = this.#store.getState().controlled;
    this.#sendVisible();
    return shown && this.#resumes;
  }

  #sendVisible(): void {
    if (this.#machine) this.#send(this.#machine.setVisible(this.#visible()));
  }

  readonly #visible = (): boolean => this.#shown && !document.hidden;

  async #start(look: TerminalLook): Promise<void> {
    const { signal } = this.#abort;
    if (!runsTerminals()) return this.#stop("unsupported");
    this.#startWorker();
    document.addEventListener("visibilitychange", () => this.#visibilityChanged(), { signal });
    try {
      const bindings = await loadBindings();
      if (signal.aborted) return;
      this.#bindings = bindings;
      this.#machine = new bindings.TerminalMachine();
      // Before the browser is asked for a GPU: the person may be typing already.
      this.#startInput(bindings);
    } catch {
      return this.#stop("engine");
    }
    const backend = await preferredBackend().catch(() => undefined);
    if (signal.aborted) return;
    if (!backend) return this.#stop("unsupported");
    this.#startSurface(backend, look);
    void this.#connect();
  }

  #startSurface(backend: RendererBackend, look: TerminalLook): void {
    this.surface = new TerminalSurface(this.#elements.host, {
      backend,
      look,
      events: {
        window: (window) => this.#command({ kind: "window", window }),
        drawn: () => this.#command({ kind: "drawn" }),
        redraw: () => this.#command({ kind: "redraw" }),
        moved: (position) => this.#update(position),
        measured: (grid) => this.#measured(grid),
        caret: (rect) => this.#input?.placeCaret(rect),
        failed: () => this.#stop("engine"),
      },
    });
    if (this.#input?.hasFocus()) this.surface.setFocused(true);
  }

  #startInput(rules: Bindings): void {
    this.#input = new TerminalInput({
      ...this.#elements,
      rules,
      policy: this.#keys,
      typed: (typed) => this.#command({ kind: "type", input: typed }),
      composing: (preedit) => {
        // The cursor, where the composed text is drawn, may be out of view.
        if (preedit.text) this.surface?.scrollToLatest();
        this.surface?.setPreedit(preedit);
      },
      focused: (focused) => this.surface?.setFocused(focused),
      entered: () => {
        if (!this.#machine) return;
        if (this.waiting) return this.tryNow();
        this.#closePaste(this.#machine);
        this.#send(this.#machine.take());
      },
    });
  }

  #measured({ cols, rows, cellWidth, cellHeight }: TerminalGrid): void {
    if (this.#machine) this.#send(this.#machine.resized(cols, rows, cellWidth, cellHeight));
  }

  #startWorker(): void {
    const { signal } = this.#abort;
    const worker = new Worker(new URL("./terminal.worker.ts", import.meta.url), {
      type: "module",
      name: "sigo-terminal",
    });
    worker.addEventListener(
      "message",
      ({ data }: MessageEvent<TerminalWorkerEvent>) => this.#receive(data),
      { signal },
    );
    worker.addEventListener(
      "error",
      () => {
        this.#stop("engine");
        // Its script may never run, so it may never read the close command.
        worker.terminate();
      },
      { signal },
    );
    this.#worker = worker;
  }

  #command(command: TerminalWorkerCommand, transfer: Transferable[] = []): void {
    this.#worker?.postMessage(command, { transfer });
  }

  #send(actions: readonly TerminalAction[]): void {
    const records = actions.filter((action) => action.kind !== "inputRefused");
    if (records.length < actions.length) this.#update({ inputCutOff: true });
    if (records.length > 0) this.#command({ kind: "send", actions: records });
  }

  /** Publish only real changes: this runs for every drawn screen. */
  #update(change: Partial<Omit<TerminalSessionState, "link">>): void {
    const state = this.#store.getState();
    const next = { ...state, ...change };
    const keys = Object.keys(change) as (keyof typeof change)[];
    if (keys.some((key) => next[key] !== state[key])) this.#store.setState(next);
  }

  #link(kind: "lost" | "live" | "paused"): void {
    const { link } = this.#store.getState();
    if (kind !== "live") {
      this.#resume = undefined;
      this.#closingPaste = false;
      this.#justTyped.forget();
      this.#update({ controlled: false, restoring: false });
    }
    // The first connection, and a loss that is shown already, keep their words.
    if (kind === "lost" && (link.kind === "connecting" || link.kind === "reconnecting")) return;
    if (link.kind !== kind) this.#store.setState({ link: { kind } });
  }

  #stop(problem: TerminalProblem): void {
    if (this.#abort.signal.aborted) return;
    this.#store.setState({ link: { kind: "stopped", problem } });
    this.dispose();
  }

  async #connect(): Promise<void> {
    const { signal } = this.#abort;
    try {
      const channel = await this.#client.channel();
      if (signal.aborted) return;
      this.#unfollow ??= channel.followStatus((state) => this.#reconnect.channel(state));
      const port = channel.openTerminalRecords(MAX_TERMINAL_RECORDS_MESSAGE_BYTES);
      this.#command({ kind: "open", reference: this.#reference, clientInstance: this.#instance }, [
        port,
      ]);
    } catch (error) {
      if (!signal.aborted) this.#lost(refusedStream(error));
    }
  }

  /** No stream, and no first one on its way: what the user does now must not count later. */
  get waiting(): boolean {
    if (this.#reconnect.waiting) return true;
    const { kind } = this.#store.getState().link;
    return kind === "lost" || kind === "reconnecting" || kind === "paused";
  }

  tryNow(): void {
    this.#reconnect.now();
  }

  #receive(event: TerminalWorkerEvent): void {
    if (this.#abort.signal.aborted) return;
    // The parser can fail before the bindings bring the machine.
    if (event.kind === "failed") return this.#stop("engine");
    const machine = this.#machine;
    if (!machine) return;
    switch (event.kind) {
      case "hello":
        if (!event.supported) return this.#stop("update-required");
        // Observing, unless the person just created it: an open program keeps its size.
        this.#send(this.#opened ? machine.remount() : machine.mount(this.#visible(), this.#take));
        this.#opened = true;
        this.#type(machine, this.#early.take());
        return;
      case "mounted":
        return this.#mounted(machine);
      case "control":
        return this.#control(machine, event.record);
      case "moved":
        return this.#send(machine.ptyMoved(event.seq, event.cols, event.rows));
      case "typed":
        return this.#typed(machine, event);
      case "input-lost":
        this.#openPaste = event.openPaste;
        return this.#update({ inputCutOff: true });
      case "unmounted":
        return this.#unmounted(machine, event.reason);
      case "closed":
        this.#send(machine.streamReset());
        return this.#lost(event.reason);
      case "screen":
        this.surface?.show(event.screen);
        this.#update({ trimmed: event.screen.trimmed });
    }
  }

  #typed(machine: TerminalMachine, event: Extract<TerminalWorkerEvent, { kind: "typed" }>): void {
    if (!this.#bindings) return;
    const bytes = typedBytes(this.#bindings, event);
    if (bytes.byteLength === 0) return;
    if (this.waiting) return this.#update({ notSent: true });
    this.surface?.scrollToLatest();
    this.#update({ inputCutOff: false, notSent: false });
    if (this.#opened) this.#type(machine, bytes);
    else this.#early.add(bytes);
  }

  #type(machine: TerminalMachine, bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;
    this.#closePaste(machine);
    this.#send(machine.input(bytes));
  }

  /**
   * Ends a paste that was cut off, before anything else that the user types: until then the program
   * takes every key as pasted text. The Worker leaves it out when the program ended the paste itself.
   */
  #closePaste(machine: TerminalMachine): void {
    // The machine drops input while it has no mount.
    if (!this.#openPaste || this.#closingPaste || machine.state.kind === "unmounted") return;
    this.#closingPaste = true;
    this.#send(machine.input(END_OF_PASTE));
  }

  #mounted(machine: TerminalMachine): void {
    const actions = machine.mounted();
    const take = actions.find((action) => action.kind === "take");
    this.#resume = take?.resume ? take.takeId : undefined;
    this.#send(actions);
    this.#reconnect.live();
    this.#update({ restoring: this.#resume !== undefined });
    this.#link("live");
  }

  #control(machine: TerminalMachine, record: ControlRecord): void {
    const holder = holderName(record);
    this.#justTyped.control(record);
    this.#send(
      machine.control(
        record.epoch,
        record.takeId,
        record.take,
        record.grid?.cols ?? 0,
        record.grid?.rows ?? 0,
        record.owner,
        holder,
      ),
    );
    const { kind } = machine.state;
    const controlled = kind === "controlled";
    if (controlled) {
      // Control that returned by itself, after a reconnect, brings no typing.
      this.#closePaste(machine);
      this.#openPaste = false;
    }
    // Without control the machine drops what it held.
    if (kind !== "taking") this.#closingPaste = false;
    if (record.takeId === this.#resume) this.#resume = undefined;
    this.#update({ holder, controlled, restoring: this.#resume !== undefined });
  }

  #unmounted(machine: TerminalMachine, reason: UnmountReason): void {
    if (reason !== "core_unavailable") {
      machine.unmounted("ended");
      return this.#stop(unmountProblem(reason));
    }
    // The terminal service is restarting; the stream itself still works.
    machine.unmounted("service_lost");
    this.#link("lost");
    this.#reconnect.after(() => this.#send(machine.remount()));
  }

  #lost(reason: StreamCloseReason): void {
    // Text from before a failure must not reach the program by surprise later.
    if (this.#early.take().byteLength > 0) this.#update({ notSent: true });
    if (reason === "update-required") return this.#stop("update-required");
    if (reason === "revoked") return this.#stop("refused");
    if (reason === "pending-approval") this.#reconnect.because("approval");
    this.#link(document.hidden ? "paused" : "lost");
    const next = () => void this.#connect();
    // A page that stays hidden would only be refused again; `visibilitychange` connects it.
    if (document.hidden) this.#reconnect.hold(next);
    else this.#reconnect.after(next);
  }

  #visibilityChanged(): void {
    this.#sendVisible();
    if (document.hidden) return;
    if (this.#store.getState().link.kind === "paused") this.#link("lost");
    this.#reconnect.now();
  }
}
