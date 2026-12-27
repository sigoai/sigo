// @vitest-environment node
import { INFO_WORDS } from "@sigo/terminal-engine/layout";
import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  TERMINAL_RECORDS_VERSION,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { refuseTerminalRecords } from "../environment/channel-operation.ts";
import { TerminalFeed } from "./terminal-feed.ts";
import type { KeyPolicy, TerminalInputOptions } from "./terminal-input.ts";
import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";
import { createTerminalSession } from "./terminal-session.ts";
import { serveTerminalWorker } from "./terminal-worker-host.ts";

/** `Promise.withResolvers`, which the browser build's type library does not have yet. */
const { deferred } = vi.hoisted(() => ({
  deferred<T = void>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    return { promise, resolve, reject };
  },
}));
const engine = vi.hoisted(() => ({
  /** Resolves with the bindings; a test can hold it back or reject it. */
  bindings: undefined as unknown as ReturnType<typeof deferred<void>>,
  /** Resolves when the browser said what it can draw with. */
  backend: undefined as unknown as ReturnType<typeof deferred<void>>,
  liveMachines: 0,
  liveSurfaces: 0,
  /** What the page told the machine, in order. */
  told: [] as unknown[][],
  /** Whether the pane is in view, as the machine was told. */
  seen: [] as unknown[][],
  state: "observing",
  /** The machine has no room for more input before it has control. */
  full: false,
  /** The machine asks for the control it had before the stream was lost. */
  resumes: false,
  surface: undefined as unknown as { measured: (grid: object) => void },
  input: undefined as unknown as TerminalInputOptions,
  interaction: undefined as unknown as {
    type: (bytes: Uint8Array) => void;
    point: (bytes: Uint8Array) => void;
  },
}));

// The machine's rules are tested in Rust. This one mounts, records what it is told, and counts the
// instances not freed.
vi.mock("@sigo/terminal-engine/bindings", () => {
  class TerminalMachine {
    constructor() {
      engine.liveMachines += 1;
    }
    mount = (...args: [number, number, number, number, boolean, boolean]) => {
      const [cols, rows, , , visible, take] = args;
      engine.seen.push(["mount", visible, take]);
      return [{ kind: "mount", cols, rows, visible }];
    };
    remount = () => [{ kind: "mount", cols: 80, rows: 24, visible: true }];
    mounted = () =>
      engine.resumes ? [{ kind: "take", takeId: 7, cols: 80, rows: 24, resume: true }] : [];
    control = (...args: unknown[]) => this.#tell("control", args);
    resized = (...args: unknown[]) => this.#tell("resized", args);
    ptyMoved = (...args: unknown[]) => this.#tell("ptyMoved", args);
    input = (...args: unknown[]) => {
      this.#tell("input", args);
      return engine.full ? [{ kind: "inputRefused" }] : [];
    };
    pointerInput = (...args: unknown[]) => this.#tell("pointerInput", args);
    take = (...args: unknown[]) => this.#tell("take", args);
    reply = (...args: unknown[]) => this.#tell("reply", args);
    imageChunkReady = () => [];
    get state() {
      return { kind: engine.state };
    }
    #tell(event: string, args: unknown[]) {
      engine.told.push([event, ...args]);
      return [];
    }
    streamReset = () => [];
    leave = () => [{ kind: "unmount" }];
    setVisible = (visible: boolean) => {
      engine.seen.push(["setVisible", visible]);
      return [{ kind: "visibility", visible }];
    };
    free() {
      engine.liveMachines -= 1;
    }
  }
  return {
    preferredBackend: () => engine.backend.promise.then(() => "webgl2"),
    loadBindings: () =>
      engine.bindings.promise.then(() => ({
        TerminalMachine,
        encodeTextPaste: (text: string) => new TextEncoder().encode(text),
      })),
  };
});
vi.mock("./terminal-surface.ts", () => ({
  TerminalSurface: class {
    constructor(_host: unknown, options: { events: typeof engine.surface }) {
      engine.liveSurfaces += 1;
      engine.surface = options.events;
    }
    show() {}
    setFocused() {}
    scrollToLatest() {}
    dispose() {
      engine.liveSurfaces -= 1;
    }
  },
}));
vi.mock("./terminal-interaction.ts", () => ({
  TerminalInteraction: class {
    search = {};
    constructor(options: typeof engine.interaction) {
      engine.interaction = options;
    }
    screen() {}
    typed() {}
    dispose() {}
  },
}));
vi.mock("./terminal-input.ts", async (original) => ({
  ...(await original<typeof import("./terminal-input.ts")>()),
  TerminalInput: class {
    constructor(options: TerminalInputOptions) {
      engine.input = options;
    }
    hasFocus = () => true;
    dispose() {}
  },
}));

const reference = {
  environmentId: "cb207d1c-6518-4b54-9d4b-1593219143d2",
  coreId: "core-1",
  terminalId: "main.shell",
};
const look = {
  fontFamily: "monospace",
  fontSize: 13,
  foreground: 0,
  background: 0,
  cursor: 0,
  palette: [],
};

/** Runs the real Worker code next to the page. `parser` settles when Ghostty's wasm loaded. */
class InProcessWorker extends EventTarget {
  static parser = deferred();
  static all: InProcessWorker[] = [];
  closed = false;
  terminated = false;
  readonly #scope: EventTarget;

  constructor() {
    super();
    InProcessWorker.all.push(this);
    this.#scope = Object.assign(new EventTarget(), {
      postMessage: (data: TerminalWorkerEvent) =>
        this.dispatchEvent(new MessageEvent("message", { data })),
      close: () => {
        this.closed = true;
      },
    });
    serveTerminalWorker(this.#scope as never, (post) =>
      InProcessWorker.parser.promise.then(() => new TerminalFeed({ createTerminal, post })),
    );
  }

  postMessage(data: TerminalWorkerCommand, { transfer }: { transfer: Transferable[] }) {
    const ports = transfer.filter((item) => item instanceof MessagePort);
    this.#scope.dispatchEvent(new MessageEvent("message", { data, ports }));
  }

  terminate() {
    this.terminated = true;
  }
}

function createTerminal() {
  return {
    writeCounting: () => 0,
    setCellSize() {},
    encodeMouse: () => new Uint8Array([7]),
    search: () => ({ total: 0, matches: [] }),
    resize() {},
    takeScreen: () => ({
      info: new Uint32Array(INFO_WORDS),
      rows: new Uint16Array(0),
      cells: new Uint32Array(0),
      extras: new Uint32Array(0),
    }),
    history: () => {
      throw new Error("no history");
    },
    encodeKey: () => new Uint8Array(0),
    inputModes: () => ({ bracketedPaste: false, kittyFlags: 0 }),
    placements: () => new Uint32Array(0),
    image: () => undefined,
    takeAnswers: () => [],
    takeEvents: () => [],
    free() {},
  };
}

/** The channel Worker's end of each records stream the page opened. */
interface OpenedStream {
  readonly peer: MessagePort;
  readonly sent: UpstreamRecord[];
  readonly canceled: () => boolean;
  readonly send: (record: DownstreamRecord) => void;
}

function setup() {
  const streams: OpenedStream[] = [];
  const ports: MessagePort[] = [];
  const client = {
    channel: vi.fn<() => Promise<unknown>>(async () => ({
      followStatus: () => () => {},
      openTerminalRecords() {
        const { port1, port2: peer } = new MessageChannel();
        ports.push(port1, peer);
        const sent: UpstreamRecord[] = [];
        let canceled = false;
        peer.addEventListener("message", ({ data }: MessageEvent) => {
          if (data.kind === "cancel") canceled = true;
          if (data.kind === "send")
            sent.push(...decodeTerminalRecords(new Uint8Array(data.bytes), "up"));
        });
        peer.start();
        const send = (record: DownstreamRecord) =>
          peer.postMessage({ kind: "data", bytes: encodeTerminalRecord(record).buffer }, []);
        streams.push({ peer, sent, send, canceled: () => canceled });
        return port1;
      },
    })),
  };
  const session = createTerminalSession({
    client: client as never,
    reference,
    look,
    keys: {} as KeyPolicy,
  });
  const detach = session.attach({
    host: new EventTarget() as HTMLElement,
    input: new EventTarget() as HTMLTextAreaElement,
  });
  cleanups.push(() => {
    detach();
    for (const port of ports) port.close();
  });
  const link = () => session.store.getState().link;
  async function live() {
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    const [stream] = streams;
    if (!stream) throw new Error("no stream");
    engine.surface.measured({ cols: 80, rows: 24, cellWidth: 8, cellHeight: 17 });
    stream.peer.postMessage({ kind: "open" }, []);
    stream.send({ kind: "hello", version: TERMINAL_RECORDS_VERSION, maxRecordBytes: 65_600 });
    await vi.waitFor(() => expect(stream.sent).toHaveLength(1));
    stream.send({ kind: "mounted", mountId: 1 });
    await vi.waitFor(() => expect(link()).toEqual({ kind: "live" }));
    return stream;
  }
  return { client, session, detach, streams, link, live };
}

let page: EventTarget & { hidden: boolean };
const cleanups: (() => void)[] = [];

function show(visible: boolean) {
  page.hidden = !visible;
  page.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  engine.bindings = deferred();
  engine.bindings.promise.catch(() => {});
  engine.backend = deferred();
  engine.backend.resolve();
  engine.liveMachines = 0;
  engine.liveSurfaces = 0;
  engine.told = [];
  engine.seen = [];
  engine.state = "observing";
  engine.full = false;
  engine.resumes = false;
  InProcessWorker.parser = deferred();
  InProcessWorker.parser.promise.catch(() => {});
  InProcessWorker.all = [];
  page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("Worker", InProcessWorker);
  vi.stubGlobal("OffscreenCanvas", () => {});
  vi.stubGlobal("ResizeObserver", () => {});
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("a parser that fails before the bindings load stops the pane and its Worker", async () => {
  const { link, client } = setup();
  await vi.waitFor(() => expect(InProcessWorker.all).toHaveLength(1));
  InProcessWorker.parser.reject(new Error("no wasm"));
  await vi.waitFor(() => expect(link()).toEqual({ kind: "stopped", problem: "engine" }));
  await vi.waitFor(() => expect(InProcessWorker.all[0]?.closed).toBe(true));

  engine.bindings.resolve();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(client.channel).not.toHaveBeenCalled();
  expect(engine).toMatchObject({ liveMachines: 0, liveSurfaces: 0 });
});

test("a parser that fails after the stream was handed over gives the stream back", async () => {
  const { link, streams } = setup();
  engine.bindings.resolve();
  await vi.waitFor(() => expect(streams).toHaveLength(1));
  InProcessWorker.parser.reject(new Error("no wasm"));
  await vi.waitFor(() => expect(streams[0]?.canceled()).toBe(true));
  expect(link()).toEqual({ kind: "stopped", problem: "engine" });
  await vi.waitFor(() => expect(InProcessWorker.all[0]?.closed).toBe(true));
  expect(engine).toMatchObject({ liveMachines: 0, liveSurfaces: 0 });
});

test("a Worker whose script does not run is terminated", async () => {
  const { link } = setup();
  await vi.waitFor(() => expect(InProcessWorker.all).toHaveLength(1));
  InProcessWorker.all[0]?.dispatchEvent(new Event("error"));
  expect(link()).toEqual({ kind: "stopped", problem: "engine" });
  expect(InProcessWorker.all[0]?.terminated).toBe(true);
});

test("what is typed while the terminal opens reaches the program, whole and in order", async () => {
  engine.backend = deferred();
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  engine.input = undefined as never;
  const { live, streams } = setup();
  // The browser may take long to say what it can draw with; the keyboard does not wait for it.
  await vi.waitFor(() => expect(engine.input).toBeDefined());
  // More pieces than the machine keeps while it waits for control.
  const text = "echo ".repeat(20);
  for (const character of text) engine.input.typed({ kind: "text", text: character });
  engine.backend.resolve();
  await vi.waitFor(() => expect(streams).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const typed = () => engine.told.filter(([event]) => event === "input");
  expect(typed(), "the machine drops input before its mount").toEqual([]);
  await live();
  expect(typed()).toEqual([["input", new TextEncoder().encode(text)]]);
});

test("a pane mounts with the grid it was measured at, and not before", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { streams } = setup();
  await vi.waitFor(() => expect(streams).toHaveLength(1));
  const [stream] = streams;
  stream?.peer.postMessage({ kind: "open" }, []);
  stream?.send({ kind: "hello", version: TERMINAL_RECORDS_VERSION, maxRecordBytes: 65_600 });
  engine.input.typed({ kind: "text", text: "ls" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(stream?.sent).toEqual([]);

  engine.surface.measured({ cols: 132, rows: 41, cellWidth: 8, cellHeight: 17 });
  await vi.waitFor(() =>
    expect(stream?.sent).toMatchObject([{ kind: "mount", grid: { cols: 132, rows: 41 } }]),
  );
  expect(engine.told, "the grid came with the mount").toEqual([
    ["input", new TextEncoder().encode("ls")],
  ]);
});

test("text typed before a connection that failed is not typed later, and the page says it", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  engine.input = undefined as never;
  const { live, client, session } = setup();
  const channel = deferred<unknown>();
  client.channel.mockImplementationOnce(() => channel.promise);
  await vi.waitFor(() => expect(engine.input).toBeDefined());
  engine.input.typed({ kind: "text", text: "rm" });
  // The text comes back from the Worker first.
  await new Promise((resolve) => setTimeout(resolve, 20));
  channel.reject(new Error("offline"));
  await vi.waitFor(() => expect(session.store.getState().notSent).toBe(true));
  await live();
  expect(engine.told.filter(([event]) => event === "input")).toEqual([]);
});

test("leaving the terminal ends its stream, Worker, machine and surface", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, detach, client } = setup();
  const stream = await live();
  detach();
  expect(engine).toMatchObject({ liveMachines: 0, liveSurfaces: 0 });
  // The computer keeps control and size for a lost stream, so it hears first that this one was left.
  await vi.waitFor(() => expect(stream.sent.at(-1)).toMatchObject({ kind: "unmount" }));
  expect(stream.canceled()).toBe(false);
  stream.send({ kind: "unmounted", mountId: 1, reason: "unmounted" });
  await vi.waitFor(() => expect(stream.canceled()).toBe(true));
  await vi.waitFor(() => expect(InProcessWorker.all[0]?.closed).toBe(true));

  // A page event after leaving must not open the terminal again.
  show(false);
  show(true);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(client.channel).toHaveBeenCalledTimes(1);
});

test("a computer that does not confirm the leaving does not keep the Worker", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, detach } = setup();
  const stream = await live();
  detach();
  await vi.waitFor(() => expect(stream.canceled()).toBe(true), { timeout: 3_000 });
  await vi.waitFor(() => expect(InProcessWorker.all[0]?.closed).toBe(true));
});

test("signing out while the page reconnects leaves nothing behind", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, detach, link, client } = setup();
  const stream = await live();
  // Sign-out closes the channel first; the page replaces the client and unmounts right after.
  const nextChannel = deferred<unknown>();
  client.channel.mockImplementation(() => nextChannel.promise);
  stream.peer.postMessage({ kind: "error", error: "closed" }, []);
  await vi.waitFor(() => expect(link()).toEqual({ kind: "lost" }));
  await vi.waitFor(() => expect(client.channel).toHaveBeenCalledTimes(2));
  detach();
  const openTerminalRecords = vi.fn<() => MessagePort>();
  nextChannel.resolve({ openTerminalRecords });
  await vi.waitFor(() => expect(InProcessWorker.all[0]?.closed).toBe(true));
  expect(openTerminalRecords).not.toHaveBeenCalled();
  expect(engine).toMatchObject({ liveMachines: 0, liveSurfaces: 0 });
});

test("what is typed while disconnected is dropped, and the first key after the return is sent", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, streams, client, session, link } = setup();
  const stream = await live();
  const nextChannel = deferred<unknown>();
  const { channel } = client;
  const open = channel.getMockImplementation();
  channel.mockImplementationOnce(() => nextChannel.promise);
  stream.peer.postMessage({ kind: "error", error: "closed" }, []);
  await vi.waitFor(() => expect(link()).toEqual({ kind: "lost" }));
  engine.told = [];
  engine.input.typed({ kind: "text", text: "rm" });
  engine.input.entered();
  await vi.waitFor(() => expect(session.store.getState().notSent).toBe(true));
  nextChannel.resolve(await open?.());
  await vi.waitFor(() => expect(streams).toHaveLength(2));
  const [, second] = streams;
  second?.peer.postMessage({ kind: "open" }, []);
  second?.send({ kind: "hello", version: TERMINAL_RECORDS_VERSION, maxRecordBytes: 65_600 });
  await vi.waitFor(() => expect(second?.sent).toHaveLength(1));
  second?.send({ kind: "mounted", mountId: 2 });
  await vi.waitFor(() => expect(link()).toEqual({ kind: "live" }));
  expect(engine.told).toEqual([]);

  engine.input.typed({ kind: "text", text: "l" });
  await vi.waitFor(() => expect(engine.told).toEqual([["input", new TextEncoder().encode("l")]]));
  expect(session.store.getState().notSent).toBe(false);
});

test("the pane says that it restores control until the computer has answered", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  engine.resumes = true;
  const { live, session } = setup();
  const stream = await live();
  const state = () => session.store.getState();
  expect(state().restoring).toBe(true);
  const holder = { owner: "other", holder: { kind: "device", name: "Chrome" } } as const;
  const control = { ...holder, kind: "control", mountId: 1, epoch: 1 } as const;
  // Its own old connection, or another tab: the daemon says it is this browser.
  stream.send({ ...control, viewers: [], takeId: 0, take: "none", sameDevice: true });
  await vi.waitFor(() => expect(state().holder).toBe("Another tab of this browser"));
  expect(state().restoring).toBe(true);
  stream.send({ ...control, viewers: [], takeId: 7, take: "conflict", sameDevice: false });
  await vi.waitFor(() => expect(state()).toMatchObject({ restoring: false, holder: "Chrome" }));
});

test("a computer that removed this browser stops the pane instead of being asked again", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, link, client } = setup();
  const stream = await live();
  stream.peer.postMessage({ kind: "error", error: "revoked" }, []);
  await vi.waitFor(() => expect(link()).toEqual({ kind: "stopped", problem: "refused" }));
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(client.channel).toHaveBeenCalledTimes(1);
});

test("input that does not fit while control is taken tells the user", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, session } = setup();
  const stream = await live();
  const typed = stream.sent.length;
  engine.full = true;
  engine.input.typed({ kind: "text", text: "x" } as never);
  await vi.waitFor(() => expect(session.store.getState().inputCutOff).toBe(true));
  expect(stream.sent).toHaveLength(typed);
});

test("a stream refused to a hidden page pauses the pane until the page is shown", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, link, streams } = setup();
  const first = await live();
  show(false);
  refuseTerminalRecords(first.peer, "hidden");
  await vi.waitFor(() => expect(link()).toEqual({ kind: "paused" }));
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(streams).toHaveLength(1);
  show(true);
  await vi.waitFor(() => expect(streams).toHaveLength(2));
});

test("a click and typing reach the machine; sizes and control reach it in order", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live } = setup();
  await vi.waitFor(() => expect(engine.surface).toBeDefined());
  const stream = await live();
  engine.surface.measured({ cols: 90, rows: 30, cellWidth: 8, cellHeight: 17 });
  engine.input.entered();
  engine.input.typed({ kind: "text", text: "\u4f60\u597d" });
  engine.input.typed({ kind: "text", text: "" });
  engine.input.typed({ kind: "paste", text: "p" });
  await vi.waitFor(() => expect(engine.told).toHaveLength(4));
  stream.send({ kind: "moved", mountId: 1, seq: 0, cols: 90, rows: 30 });
  stream.send({
    kind: "control",
    mountId: 1,
    epoch: 4,
    takeId: 1,
    take: "taken",
    grid: { cols: 90, rows: 30 },
    viewers: [],
    owner: "self",
  });
  await vi.waitFor(() => expect(engine.told).toHaveLength(6));
  const bytes = (text: string) => new TextEncoder().encode(text);
  expect(engine.told).toEqual([
    ["resized", 90, 30, 8, 17],
    ["take"],
    ["input", bytes("\u4f60\u597d")],
    ["input", bytes("p")],
    ["ptyMoved", 0, 90, 30],
    ["control", 4, 1, "taken", 90, 30, "self", undefined],
  ]);
});

test("another device that takes over is named, for 10 s as the one that just typed", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, session } = setup();
  const stream = await live();
  const state = () => session.store.getState();
  const control = (epoch: number, owner: "self" | "other") =>
    stream.send({
      kind: "control",
      mountId: 1,
      epoch,
      takeId: 0,
      take: "none",
      viewers: [],
      ...(owner === "self"
        ? { owner }
        : { owner, holder: { kind: "device", name: "iPhone" }, sameDevice: false }),
    });
  // Who had control before this page came did not just type.
  control(1, "other");
  await vi.waitFor(() => expect(state()).toMatchObject({ holder: "iPhone", justTyped: false }));
  engine.state = "controlled";
  control(2, "self");
  await vi.waitFor(() => expect(state()).toMatchObject({ controlled: true, holder: undefined }));

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  engine.state = "observing";
  control(3, "other");
  await vi.waitFor(() =>
    expect(state()).toMatchObject({ controlled: false, holder: "iPhone", justTyped: true }),
  );
  vi.advanceTimersByTime(9_900);
  expect(state().justTyped).toBe(true);
  vi.advanceTimersByTime(200);
  expect(state()).toMatchObject({ holder: "iPhone", justTyped: false });
});

test("a hidden pane is not visible, and says on its return whether it had control", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, session } = setup();
  await live();
  expect(engine.seen).toEqual([["mount", true, false]]);
  const visible = () => engine.seen.slice(1).map(([, value]) => value);

  expect(session.setShown(false)).toBe(false);
  expect(session.setShown(true)).toBe(false);
  session.store.setState({ controlled: true });
  session.setShown(false);
  // The browser tab comes back, but this pane is still behind another one.
  show(false);
  show(true);
  expect(visible()).toEqual([false, true, false, false, false]);
  expect(session.setShown(true)).toBe(true);
  expect(visible().at(-1)).toBe(true);
});

test("a paste that was cut off is ended before the next typing, and the page says it", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, session } = setup();
  await vi.waitFor(() => expect(engine.surface).toBeDefined());
  const stream = await live();
  const worker = InProcessWorker.all.at(-1);
  const end = new TextEncoder().encode("\x1b[201~");
  const lost = () =>
    worker?.dispatchEvent(
      new MessageEvent("message", { data: { kind: "input-lost", openPaste: true } }),
    );
  lost();
  expect(session.store.getState().inputCutOff).toBe(true);
  engine.state = "taking";
  engine.input.typed({ kind: "text", text: "a" });
  engine.input.typed({ kind: "text", text: "b" });
  await vi.waitFor(() => expect(engine.told).toHaveLength(3));
  expect(engine.told).toEqual([
    ["input", end],
    ["input", new TextEncoder().encode("a")],
    ["input", new TextEncoder().encode("b")],
  ]);
  expect(session.store.getState().inputCutOff).toBe(false);

  // After a reconnect control returns without any typing.
  engine.told = [];
  const controlled: DownstreamRecord & { kind: "control" } = {
    kind: "control",
    mountId: 1,
    epoch: 5,
    takeId: 1,
    take: "taken",
    grid: { cols: 80, rows: 24 },
    viewers: [],
    owner: "self",
  };
  engine.state = "controlled";
  stream.send(controlled);
  await vi.waitFor(() => expect(session.store.getState().controlled).toBe(true));
  lost();
  stream.send({ ...controlled, epoch: 6 });
  await vi.waitFor(() =>
    expect(engine.told.filter(([event]) => event === "input")).toHaveLength(1),
  );
  expect(engine.told.at(-1)).toEqual(["input", end]);
});

test("a mouse press takes control like typing, and other reports only follow it", async () => {
  const { live } = setup();
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  await live();
  engine.told = [];
  engine.interaction.type(Uint8Array.of(7));
  engine.interaction.point(Uint8Array.of(8));
  expect(engine.told).toEqual([
    ["input", Uint8Array.of(7)],
    ["pointerInput", Uint8Array.of(8)],
  ]);
});

test("inserted text goes in as one paste, after the keys before it", async () => {
  const { session, live } = setup();
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  await live();
  engine.told = [];
  engine.input.typed({ kind: "text", text: "a" });
  session.insert("src/a.ts");
  engine.input.typed({ kind: "text", text: "b" });
  await vi.waitFor(() => expect(engine.told).toHaveLength(3));
  expect(engine.told.map(([, data]) => new TextDecoder().decode(data as Uint8Array))).toEqual([
    "a",
    "src/a.ts",
    "b",
  ]);
});
