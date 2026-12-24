import { createStore, type ManagedStore } from "@sigo/state";
import {
  loadBindings,
  preferredBackend,
  type RendererBackend,
  type TerminalAction,
  type TerminalMachine,
} from "@sigo/terminal-engine/bindings";
import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  type ControlRecord,
  type TerminalReference,
  type UnmountReason,
} from "@sigo/terminals/contract";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { StreamCloseReason } from "../environment/stream-channel-transports.ts";
import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";
import { TerminalSurface, type TerminalLook, type TerminalPosition } from "./terminal-surface.ts";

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
  /** Older output was dropped to stay inside the history limit. */
  readonly trimmed: boolean;
}

export interface TerminalSession {
  readonly store: ManagedStore<TerminalSessionState>;
  /** Show the terminal in a scroll container until the returned function runs. */
  readonly attach: (host: HTMLElement | null) => () => void;
  readonly setLook: (look: TerminalLook) => void;
  readonly scrollToLatest: () => void;
  /** Start again after a problem. */
  readonly retry: () => void;
}

const INITIAL: TerminalSessionState = {
  link: { kind: "connecting" },
  holder: undefined,
  atLatest: true,
  atEarliest: false,
  trimmed: false,
};
const RETRY_MS = { first: 100, longest: 1000 };

export function createTerminalSession(options: {
  client: Pick<EnvironmentClient, "channel">;
  reference: TerminalReference;
  look: TerminalLook;
}): TerminalSession {
  const store = createStore<TerminalSessionState>(() => INITIAL);
  let { look } = options;
  let host: HTMLElement | undefined;
  let view: TerminalConnection | undefined;

  function start() {
    view?.dispose();
    view = undefined;
    if (!host) return;
    store.setState(INITIAL, true);
    view = new TerminalConnection({ ...options, host, look, store });
  }
  return {
    store,
    attach(element) {
      host = element ?? undefined;
      start();
      return () => {
        host = undefined;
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
  readonly #abort = new AbortController();
  #worker: Worker | undefined;
  #machine: TerminalMachine | undefined;
  #opened = false;
  #retryMs = RETRY_MS.first;
  #retry: ReturnType<typeof setTimeout> | undefined;
  /** The stream ended while the page was hidden; showing the page opens a new one. */
  #waitingForPage = false;

  constructor(options: {
    client: Pick<EnvironmentClient, "channel">;
    reference: TerminalReference;
    host: HTMLElement;
    look: TerminalLook;
    store: ManagedStore<TerminalSessionState>;
  }) {
    this.#client = options.client;
    this.#reference = options.reference;
    this.#store = options.store;
    void this.#start(options.host, options.look);
  }

  dispose(): void {
    this.#abort.abort();
    clearTimeout(this.#retry);
    // The Worker closes itself after it has told the channel, also when its parser did not load.
    this.#command({ kind: "close" });
    this.surface?.dispose();
    this.surface = undefined;
    this.#machine?.free();
    this.#machine = undefined;
  }

  async #start(host: HTMLElement, look: TerminalLook): Promise<void> {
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
        failed: () => this.#stop("engine"),
      },
    });
    document.addEventListener("visibilitychange", () => this.#visibilityChanged(), { signal });
    try {
      const { TerminalMachine } = await loadBindings();
      if (signal.aborted) return;
      this.#machine = new TerminalMachine();
    } catch {
      return this.#stop("engine");
    }
    void this.#connect();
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
    if (actions.length > 0) this.#command({ kind: "send", actions });
  }

  /** Publish only real changes: this runs for every drawn screen. */
  #update(change: Partial<Omit<TerminalSessionState, "link">>): void {
    const state = this.#store.getState();
    const next = { ...state, ...change };
    if (
      next.holder !== state.holder ||
      next.trimmed !== state.trimmed ||
      next.atLatest !== state.atLatest ||
      next.atEarliest !== state.atEarliest
    )
      this.#store.setState(next);
  }

  #link(kind: "connecting" | "live" | "paused"): void {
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
      this.#command({ kind: "open", reference: this.#reference }, [port]);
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

  #control(machine: TerminalMachine, record: ControlRecord): void {
    const holder = holderName(record);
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
    this.#update({ holder });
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
