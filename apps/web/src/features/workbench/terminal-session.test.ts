// @vitest-environment node
import { INFO_WORDS } from "@sigo/terminal-vt/layout";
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
  liveMachines: 0,
  liveSurfaces: 0,
}));

// The machine's rules are tested in Rust. This one mounts, and counts the instances not freed.
vi.mock("@sigo/terminal-engine/bindings", () => {
  class TerminalMachine {
    constructor() {
      engine.liveMachines += 1;
    }
    mount = (visible: boolean) => [{ kind: "mount", visible }];
    remount = () => [{ kind: "mount", visible: true }];
    mounted = () => [];
    control = () => [];
    streamReset = () => [];
    setVisible = (visible: boolean) => [{ kind: "visibility", visible }];
    free() {
      engine.liveMachines -= 1;
    }
  }
  return {
    preferredBackend: () => Promise.resolve("webgl2"),
    loadBindings: () => engine.bindings.promise.then(() => ({ TerminalMachine })),
  };
});
vi.mock("./terminal-surface.ts", () => ({
  TerminalSurface: class {
    constructor() {
      engine.liveSurfaces += 1;
    }
    show() {}
    dispose() {
      engine.liveSurfaces -= 1;
    }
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
    write() {},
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
  const session = createTerminalSession({ client: client as never, reference, look });
  const detach = session.attach({} as HTMLElement);
  cleanups.push(() => {
    detach();
    for (const port of ports) port.close();
  });
  const link = () => session.store.getState().link;
  async function live() {
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    const [stream] = streams;
    if (!stream) throw new Error("no stream");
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
  engine.liveMachines = 0;
  engine.liveSurfaces = 0;
  InProcessWorker.parser = deferred();
  InProcessWorker.parser.promise.catch(() => {});
  InProcessWorker.all = [];
  page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  vi.stubGlobal("Worker", InProcessWorker);
  vi.stubGlobal("OffscreenCanvas", () => {});
  vi.stubGlobal("ResizeObserver", () => {});
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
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

test("leaving the terminal ends its stream, Worker, machine and surface", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, detach, client } = setup();
  const stream = await live();
  detach();
  await vi.waitFor(() => expect(stream.canceled()).toBe(true));
  await vi.waitFor(() => expect(InProcessWorker.all[0]?.closed).toBe(true));
  expect(engine).toMatchObject({ liveMachines: 0, liveSurfaces: 0 });

  // A page event after leaving must not open the terminal again.
  show(false);
  show(true);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(client.channel).toHaveBeenCalledTimes(1);
});

test("signing out while the page reconnects leaves nothing behind", async () => {
  engine.bindings.resolve();
  InProcessWorker.parser.resolve();
  const { live, detach, link, client } = setup();
  const stream = await live();
  // Sign-out revokes the channel first; the page replaces the client and unmounts right after.
  const nextChannel = deferred<unknown>();
  client.channel.mockImplementation(() => nextChannel.promise);
  stream.peer.postMessage({ kind: "error", error: "revoked" }, []);
  await vi.waitFor(() => expect(link()).toEqual({ kind: "connecting" }));
  await vi.waitFor(() => expect(client.channel).toHaveBeenCalledTimes(2));
  detach();
  const openTerminalRecords = vi.fn<() => MessagePort>();
  nextChannel.resolve({ openTerminalRecords });
  await vi.waitFor(() => expect(InProcessWorker.all[0]?.closed).toBe(true));
  expect(openTerminalRecords).not.toHaveBeenCalled();
  expect(engine).toMatchObject({ liveMachines: 0, liveSurfaces: 0 });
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
