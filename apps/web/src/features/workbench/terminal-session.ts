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
import { GridHold } from "./grid-hold.ts";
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
import { TerminalInteraction } from "./terminal-interaction.ts";
import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";
import {
  INITIAL,
  unmountProblem,
  type TerminalProblem,
  type TerminalSessionState,
} from "./terminal-session-state.ts";
import { TerminalSurface, type TerminalGrid, type TerminalLook } from "./terminal-surface.ts";
import { startTerminalWorker } from "./terminal-worker-client.ts";

/** This page: it keeps two tabs of one browser apart when one returns to a terminal (ADR-0095). */
const clientInstance = createClientInstanceId();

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
  /** While held, a new size of the pane waits: the program gets only the last one. */
  readonly setHeld: (held: boolean) => void;
  readonly scrollToLatest: () => void;
  /** Start again after a problem. */
  readonly retry: () => void;
}

const RETRY_MS = { first: 100, longest: 1000 };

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
    setHeld: (held) => view?.grid.hold(held),
    scrollToLatest: () => view?.surface?.scrollToLatest(),
    retry: start,
  };
}

/** One attached terminal: its Worker, its control machine and the records stream they share. */
class TerminalConnection {
  surface: TerminalSurface | undefined;
  readonly grid = new GridHold((grid) => this.#resized(grid));
  readonly #client: Pick<EnvironmentClient, "channel">;
  readonly #reference: TerminalReference;
  readonly #store: ManagedStore<TerminalSessionState>;
  readonly #elements: TerminalElements;
  readonly #keys: KeyPolicy;
  readonly #take: boolean;
  readonly #abort = new AbortController();
  #shown: boolean;
  /** It had control when it was hidden. */
  #resumes = false;
  #worker: Worker | undefined;
  #machine: TerminalMachine | undefined;
  #bindings: Bindings | undefined;
  #input: TerminalInput | undefined;
  #interaction: TerminalInteraction | undefined;
  #opened = false;
  readonly #early = new EarlyInput();
  #retryMs = RETRY_MS.first;
  #retry: ReturnType<typeof setTimeout> | undefined;
  /** The stream ended while the page was hidden; showing the page opens a new one. */
  #waitingForPage = false;
  /** The last control record of this mount. */
  #record: ControlRecord | undefined;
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
    clearTimeout(this.#retry);
    this.#justTyped.dispose();
    this.#input?.dispose();
    this.#input = undefined;
    this.#interaction?.dispose();
    this.#interaction = undefined;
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
    this.#worker = startTerminalWorker({
      signal,
      received: (event) => this.#receive(event),
      failed: () => this.#stop("engine"),
    });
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
    const bindings = this.#bindings;
    const machine = this.#machine;
    if (!bindings || !machine) return;
    const surface = new TerminalSurface(this.#elements.host, {
      backend,
      look,
      events: {
        window: (window) => this.#command({ kind: "window", window }),
        drawn: () => this.#command({ kind: "drawn" }),
        redraw: () => this.#command({ kind: "redraw" }),
        moved: (position) => this.#update(position),
        measured: (grid) => this.grid.measured(grid),
        caret: (rect) => this.#input?.placeCaret(rect),
        mark: (renderer, lines) => this.#interaction?.mark(renderer, lines),
        failed: () => this.#stop("engine"),
      },
    });
    this.surface = surface;
    if (this.#input?.hasFocus()) surface.setFocused(true);
    this.#interaction = new TerminalInteraction({
      host: this.#elements.host,
      bindings,
      mac: this.#keys.mac,
      surface,
      machine,
      focused: () => this.#input?.hasFocus() ?? false,
      command: (command) => this.#command(command),
      type: (bytes) => this.#type(machine, bytes),
      point: (bytes) => this.#send(machine.pointerInput(bytes)),
    });
    this.#update({ search: this.#interaction.search });
  }

  #startInput(rules: Bindings): void {
    this.#input = new TerminalInput({
      ...this.#elements,
      rules,
      policy: this.#keys,
      typed: (typed) => this.#command({ kind: "type", input: typed }),
      copy: () => this.#interaction?.copy(),
      composing: (preedit) => {
        // The cursor, where the composed text is drawn, may be out of view.
        if (preedit.text) this.surface?.scrollToLatest();
        this.surface?.setPreedit(preedit);
      },
      focused: (focused) => this.surface?.setFocused(focused),
      entered: () => {
        if (!this.#machine) return;
        this.#closePaste(this.#machine);
        this.#send(this.#machine.take());
      },
    });
  }

  #resized({ cols, rows, cellWidth, cellHeight }: TerminalGrid): void {
    if (this.#machine) this.#send(this.#machine.resized(cols, rows, cellWidth, cellHeight));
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

  #link(kind: "connecting" | "live" | "paused"): void {
    if (kind !== "live") {
      this.#closingPaste = false;
      // Who types while this page is away is unknown until the next mount says it.
      this.#record = undefined;
      this.#update({ controlled: false });
    }
    if (this.#store.getState().link.kind !== kind) this.#store.setState({ link: { kind } });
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
      const port = channel.openTerminalRecords(MAX_TERMINAL_RECORDS_MESSAGE_BYTES);
      this.#command({ kind: "open", reference: this.#reference, clientInstance }, [port]);
    } catch {
      if (!signal.aborted) this.#reconnect("closed");
    }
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
        this.#send(machine.mounted());
        this.#retryMs = RETRY_MS.first;
        this.#link("live");
        return;
      case "control":
        return this.#control(machine, event.record);
      case "size":
        return this.#send(machine.ptyResized(event.cols, event.rows));
      case "typed":
        return this.#typed(machine, event);
      case "input-lost":
        this.#openPaste = event.openPaste;
        return this.#update({ inputCutOff: true });
      case "unmounted":
        return this.#unmounted(machine, event.reason);
      case "closed":
        this.#send(machine.streamReset());
        return this.#reconnect(event.reason);
      case "screen":
        this.#interaction?.screen(event.screen);
        this.surface?.show(event.screen);
        this.#update({ trimmed: event.screen.trimmed });
        return;
      default:
        this.#interaction?.receive(event);
    }
  }

  #typed(machine: TerminalMachine, event: Extract<TerminalWorkerEvent, { kind: "typed" }>): void {
    if (!this.#bindings) return;
    const bytes = typedBytes(this.#bindings, event);
    if (bytes.byteLength === 0) return;
    this.surface?.scrollToLatest();
    this.#interaction?.typed();
    this.#update({ inputCutOff: false });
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

  #control(machine: TerminalMachine, record: ControlRecord): void {
    const holder = holderName(record);
    const changedHands =
      record.owner === "other" &&
      this.#record !== undefined &&
      (this.#record.owner !== "other" || this.#record.epoch !== record.epoch);
    this.#record = record;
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
    if (changedHands) this.#justTyped.show();
    else if (record.owner !== "other") this.#justTyped.hide();
    this.#update({ holder, controlled });
  }

  #unmounted(machine: TerminalMachine, reason: UnmountReason): void {
    if (reason !== "core_unavailable") {
      machine.unmounted("ended");
      return this.#stop(unmountProblem(reason));
    }
    // The terminal service is restarting; the stream itself still works.
    machine.unmounted("service_lost");
    this.#link("connecting");
    this.#later(() => this.#send(machine.remount()));
  }

  #reconnect(reason: StreamCloseReason): void {
    // Text from before a failure must not reach the program by surprise later.
    if (this.#early.take().byteLength > 0) this.#update({ inputCutOff: true });
    if (reason === "update-required") return this.#stop("update-required");
    this.#link(reason === "hidden" || document.hidden ? "paused" : "connecting");
    // A page that stays hidden would only be refused again; `visibilitychange` connects it.
    if (document.hidden) this.#waitingForPage = true;
    else this.#later(() => void this.#connect());
  }

  #visibilityChanged(): void {
    const visible = !document.hidden;
    this.#sendVisible();
    if (!visible || !this.#waitingForPage) return;
    this.#waitingForPage = false;
    this.#retryMs = RETRY_MS.first;
    void this.#connect();
  }

  #later(run: () => void): void {
    clearTimeout(this.#retry);
    this.#retry = setTimeout(run, this.#retryMs);
    this.#retryMs = Math.min(this.#retryMs * 2, RETRY_MS.longest);
  }
}
