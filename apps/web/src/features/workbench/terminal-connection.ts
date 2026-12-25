import type { ManagedStore } from "@sigo/state";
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
import type { TerminalFiles } from "../files/terminal-files.ts";
import { FirstMount, measures } from "./first-mount.ts";
import { GridHold } from "./grid-hold.ts";
import { holderName } from "./holder-name.ts";
import { followImageDrop } from "./image-drop.ts";
import { ImageUploads } from "./image-uploads.ts";
import { END_OF_PASTE } from "./input-uplink.ts";
import { JustTyped } from "./just-typed.ts";
import { KeyTrace } from "./key-trace.ts";
import { runsTerminals } from "./runs-terminals.ts";
import type { TerminalConnectionOptions } from "./terminal-connection-options.ts";
import {
  TerminalInput,
  typedBytes,
  type KeyPolicy,
  type TerminalElements,
} from "./terminal-input.ts";
import { TerminalInteraction } from "./terminal-interaction.ts";
import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";
import { Reconnect, refusedStream } from "./terminal-reconnect.ts";
import {
  unmountProblem,
  type TerminalProblem,
  type TerminalSessionState,
} from "./terminal-session-state.ts";
import { TerminalSurface, type TerminalGrid, type TerminalLook } from "./terminal-surface.ts";
import { startTerminalWorker } from "./terminal-worker-client.ts";

/** One attached terminal: its Worker, its control machine and the records stream they share. */
export class TerminalConnection {
  surface: TerminalSurface | undefined;
  images: ImageUploads | undefined;
  readonly grid = new GridHold((grid) => this.#resized(grid));
  readonly #client: Pick<EnvironmentClient, "channel">;
  readonly #reference: TerminalReference;
  readonly #store: ManagedStore<TerminalSessionState>;
  readonly #elements: TerminalElements;
  readonly #keys: KeyPolicy;
  /** This pane: it keeps two tabs or panes of one browser apart when one returns to a terminal (ADR-0095). */
  readonly #instance = createClientInstanceId();
  readonly #take: boolean;
  readonly #files: () => TerminalFiles | undefined;
  readonly #abort = new AbortController();
  readonly #trace: KeyTrace;
  #shown: boolean;
  /** It had control when it was hidden. */
  #resumes = false;
  #worker: Worker | undefined;
  #machine: TerminalMachine | undefined;
  #bindings: Bindings | undefined;
  #input: TerminalInput | undefined;
  #interaction: TerminalInteraction | undefined;
  readonly #first = new FirstMount((machine, grid, typed) => {
    // Observing, unless the person just created it: an open program keeps its size.
    this.#send(machine.mount(...measures(grid), this.#visible(), this.#take));
    this.#type(machine, typed);
  });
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

  constructor(options: TerminalConnectionOptions) {
    this.#client = options.client;
    this.#reference = options.reference;
    this.#store = options.store;
    this.#elements = options.elements;
    this.#keys = options.keys;
    this.#shown = options.shown;
    this.#take = options.take;
    this.#files = options.files;
    this.#trace = new KeyTrace(options.elements.input, this.#abort.signal);
    void this.#start(options.look);
  }

  dispose(): void {
    this.#abort.abort();
    this.#reconnect.dispose();
    this.#unfollow?.();
    this.#justTyped.dispose();
    this.#input?.dispose();
    this.#input = undefined;
    this.#interaction?.dispose();
    this.#interaction = undefined;
    // The computer keeps control and size for a stream that is lost, but not for one that was left (ADR-0095).
    if (this.#machine) this.#send(this.#machine.leave());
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
    if (!this.#visible()) this.images?.hidden();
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
      this.#startImages(this.#machine);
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
        measured: (grid) => {
          this.#command({ ...grid, kind: "cell" });
          this.grid.measured(grid);
        },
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
      // A click on a lost connection only asks for a new one.
      type: (bytes) => !this.waiting && this.#type(machine, bytes),
      point: (bytes) => this.#send(machine.pointerInput(bytes)),
      files: this.#files,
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
      files: (files) => this.images?.add(files, "clipboard"),
      composing: (preedit) => {
        // The cursor, where the composed text is drawn, may be out of view.
        if (preedit.text) this.surface?.scrollToLatest();
        this.surface?.setPreedit(preedit);
      },
      focused: (focused) => this.surface?.setFocused(focused),
      entered: this.take,
    });
  }

  #startImages(machine: TerminalMachine): void {
    this.images = new ImageUploads({
      machine,
      send: (actions) => {
        this.surface?.scrollToLatest();
        this.#send(actions);
      },
      transmit: (action) => this.#command({ kind: "send", actions: [action] }),
      type: (bytes) => this.#type(machine, bytes),
      connected: () => !this.waiting,
      changed: (state) => this.#update(state),
    });
    followImageDrop(this.#elements, this.#abort.signal, {
      over: (imageOver) => this.#update({ imageOver }),
      dropped: (files) => this.images?.add(files, "drop"),
    });
  }

  /** Asks for control. On a lost connection it only asks for a new one. */
  readonly take = (): void => {
    if (!this.#machine || this.waiting) return this.tryNow();
    this.#closePaste(this.#machine);
    this.#send(this.#machine.take());
  };

  insert(text: string): void {
    this.#command({ kind: "type", input: { kind: "paste", text } });
  }

  #resized(grid: TerminalGrid): void {
    if (!this.#first.sent) return this.#first.measured(grid);
    if (this.#machine) this.#send(this.#machine.resized(...measures(grid)));
  }

  #command(command: TerminalWorkerCommand, transfer: Transferable[] = []): void {
    this.#trace.command(command);
    this.#worker?.postMessage(command, { transfer });
  }

  #send(actions: readonly TerminalAction[]): void {
    const records = actions.filter(
      (action) => action.kind !== "inputRefused" && action.kind !== "imageChunk",
    );
    if (actions.some(({ kind }) => kind === "inputRefused")) this.#update({ inputCutOff: true });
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
      this.images?.lost();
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

  readonly tryNow = (): void => this.#reconnect.now();

  #receive(event: TerminalWorkerEvent): void {
    if (this.#abort.signal.aborted) return;
    // The parser can fail before the bindings bring the machine.
    if (event.kind === "failed") return this.#stop("engine");
    const machine = this.#machine;
    if (!machine) return;
    switch (event.kind) {
      case "hello":
        if (!event.supported) return this.#stop("update-required");
        return this.#first.sent ? this.#send(machine.remount()) : this.#first.ready(machine);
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
      case "answers":
        return this.#send(event.answers.flatMap((answer) => machine.reply(answer)));
      case "image-receipt":
        return this.images?.receipt(event.seq, event.accepted);
      case "image-result":
        return this.images?.result(event.pasteId, event.result);
      case "unmounted":
        return this.#unmounted(machine, event.reason);
      case "closed":
        this.#send(machine.streamReset());
        return this.#lost(event.reason);
      case "screen":
        this.#trace.screen(event.screen);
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
    if (this.waiting) return this.#update({ notSent: true });
    this.surface?.scrollToLatest();
    this.#interaction?.typed();
    this.#update({ inputCutOff: false, notSent: false });
    if (this.#first.sent) this.#type(machine, bytes);
    else this.#first.type(bytes);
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
    this.images?.control();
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
    if (this.#first.streamLost()) this.#update({ notSent: true });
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
