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
import { END_OF_PASTE } from "./input-uplink.ts";
import {
  TerminalInput,
  typedBytes,
  type KeyPolicy,
  type TerminalElements,
} from "./terminal-input.ts";
import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";
import {
  TerminalSurface,
  type TerminalGrid,
  type TerminalLook,
  type TerminalPosition,
} from "./terminal-surface.ts";

/** This page: it keeps two tabs of one browser apart when one returns to a terminal (ADR-0095). */
const clientInstance = createClientInstanceId();

/** Why the pane shows something else than a live screen. */
export type TerminalProblem =
  | "unsupported"
  | "update-required"
  | "ended"
  | "unavailable"
  | "limit"
  | "engine";

export interface TerminalSessionState extends TerminalPosition {
  readonly link:
    | { readonly kind: "connecting" }
    | { readonly kind: "live" }
    /** The channel Worker refuses streams of a page that was hidden for long; it resumes when shown. */
    | { readonly kind: "paused" }
    | { readonly kind: "stopped"; readonly problem: TerminalProblem };
  /** The device or computer in control, when the computer names it. */
  readonly holder: string | undefined;
  /** This page has control: typing goes to the program, and the program has this pane's size. */
  readonly controlled: boolean;
  /** `holder` took over a moment ago. */
  readonly justTyped: boolean;
  /** Input did not reach the program, or nobody can tell. The next typing clears it. */
  readonly inputCutOff: boolean;
  /** Older output was dropped to stay inside the history limit. */
  readonly trimmed: boolean;
}

export interface TerminalSession {
  readonly store: ManagedStore<TerminalSessionState>;
  /** Show the terminal in a scroll container, and type through a textarea, until the returned function runs. */
  readonly attach: (elements: TerminalElements) => () => void;
  readonly setLook: (look: TerminalLook) => void;
  readonly scrollToLatest: () => void;
  /** Start again after a problem. */
  readonly retry: () => void;
}

const INITIAL: TerminalSessionState = {
  link: { kind: "connecting" },
  holder: undefined,
  controlled: false,
  justTyped: false,
  inputCutOff: false,
  atLatest: true,
  atEarliest: false,
  trimmed: false,
};
const RETRY_MS = { first: 100, longest: 1000 };
/** How long the page says that another device just typed, as Mobile does. */
const JUST_TYPED_MS = 10_000;

export function createTerminalSession(options: {
  client: Pick<EnvironmentClient, "channel">;
  reference: TerminalReference;
  look: TerminalLook;
  keys: KeyPolicy;
}): TerminalSession {
  const store = createStore<TerminalSessionState>(() => INITIAL);
  let { look } = options;
  let elements: TerminalElements | undefined;
  let view: TerminalConnection | undefined;

  function start() {
    view?.dispose();
    view = undefined;
    if (!elements) return;
    store.setState(INITIAL, true);
    view = new TerminalConnection({ ...options, elements, look, store });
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
    scrollToLatest: () => view?.surface?.scrollToLatest(),
    retry: start,
  };
}

/** What the browser can draw with, or `undefined` when the Web workbench cannot run here. */
async function supportedBackend(): Promise<RendererBackend | undefined> {
  const missing = [
    typeof WebAssembly,
    typeof Worker,
    typeof OffscreenCanvas,
    typeof ResizeObserver,
  ].includes("undefined");
  return missing ? undefined : preferredBackend();
}

function unmountProblem(reason: UnmountReason): TerminalProblem {
  if (reason === "terminal_ended") return "ended";
  return reason === "limit" ? "limit" : "unavailable";
}

function holderName(record: ControlRecord): string | undefined {
  if (record.owner !== "other") return undefined;
  return record.holder.kind === "computer"
    ? "This computer"
    : (record.holder.name ?? "Another device");
}

/** One attached terminal: its Worker, its control machine and the records stream they share. */
class TerminalConnection {
  surface: TerminalSurface | undefined;
  readonly #client: Pick<EnvironmentClient, "channel">;
  readonly #reference: TerminalReference;
  readonly #store: ManagedStore<TerminalSessionState>;
  readonly #elements: TerminalElements;
  readonly #keys: KeyPolicy;
  readonly #abort = new AbortController();
  #worker: Worker | undefined;
  #machine: TerminalMachine | undefined;
  #bindings: Bindings | undefined;
  #input: TerminalInput | undefined;
  /** Measured before the machine was ready. */
  #grid: TerminalGrid | undefined;
  #opened = false;
  #retryMs = RETRY_MS.first;
  #retry: ReturnType<typeof setTimeout> | undefined;
  /** The stream ended while the page was hidden; showing the page opens a new one. */
  #waitingForPage = false;
  /** The last control record of this mount. */
  #record: ControlRecord | undefined;
  #justTyped: ReturnType<typeof setTimeout> | undefined;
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
  }) {
    this.#client = options.client;
    this.#reference = options.reference;
    this.#store = options.store;
    this.#elements = options.elements;
    this.#keys = options.keys;
    void this.#start(options.look);
  }

  dispose(): void {
    this.#abort.abort();
    clearTimeout(this.#retry);
    clearTimeout(this.#justTyped);
    this.#input?.dispose();
    this.#input = undefined;
    // The Worker closes itself after it has told the channel, also when its parser did not load.
    this.#command({ kind: "close" });
    this.surface?.dispose();
    this.surface = undefined;
    this.#machine?.free();
    this.#machine = undefined;
  }

  async #start(look: TerminalLook): Promise<void> {
    const { host } = this.#elements;
    const { signal } = this.#abort;
    const backend = await supportedBackend().catch(() => undefined);
    if (signal.aborted) return;
    if (!backend) return this.#stop("unsupported");
    this.#startWorker();
    this.surface = new TerminalSurface(host, {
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
    document.addEventListener("visibilitychange", () => this.#visibilityChanged(), { signal });
    try {
      const bindings = await loadBindings();
      if (signal.aborted) return;
      this.#bindings = bindings;
      this.#machine = new bindings.TerminalMachine();
      if (this.#grid) this.#measured(this.#grid);
      this.#startInput(bindings);
    } catch {
      return this.#stop("engine");
    }
    void this.#connect();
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
        this.#closePaste(this.#machine);
        this.#send(this.#machine.take());
      },
    });
  }

  #measured(grid: TerminalGrid): void {
    this.#grid = grid;
    const { cols, rows, cellWidth, cellHeight } = grid;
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
        // Observing: control is never taken here, so the program keeps its size.
        this.#send(this.#opened ? machine.remount() : machine.mount(!document.hidden, false));
        this.#opened = true;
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
        this.surface?.show(event.screen);
        this.#update({ trimmed: event.screen.trimmed });
    }
  }

  #typed(machine: TerminalMachine, event: Extract<TerminalWorkerEvent, { kind: "typed" }>): void {
    if (!this.#bindings) return;
    const bytes = typedBytes(this.#bindings, event);
    if (bytes.byteLength === 0) return;
    this.surface?.scrollToLatest();
    this.#update({ inputCutOff: false });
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
    if (changedHands) this.#showJustTyped();
    else if (record.owner !== "other") this.#hideJustTyped();
    this.#update({ holder, controlled });
  }

  #showJustTyped(): void {
    clearTimeout(this.#justTyped);
    this.#update({ justTyped: true });
    this.#justTyped = setTimeout(() => this.#hideJustTyped(), JUST_TYPED_MS);
  }

  #hideJustTyped(): void {
    clearTimeout(this.#justTyped);
    this.#update({ justTyped: false });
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
    if (reason === "update-required") return this.#stop("update-required");
    this.#link(reason === "hidden" || document.hidden ? "paused" : "connecting");
    // A page that stays hidden would only be refused again; `visibilitychange` connects it.
    if (document.hidden) this.#waitingForPage = true;
    else this.#later(() => void this.#connect());
  }

  #visibilityChanged(): void {
    const visible = !document.hidden;
    if (this.#machine) this.#send(this.#machine.setVisible(visible));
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
