import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  TerminalRecordReader,
  type DownstreamRecord,
  type UpstreamRecord,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { TerminalControl } from "@sigo/terminals/server";

import { TerminalDataChannels, type RecordTransport } from "../src/terminal-data-channel.ts";
import type { OpenImageLanding } from "../src/terminal-data-images.ts";
import type { WorkbenchAccess } from "../src/workbench.ts";

export const ENVIRONMENT = "env-1";

export const reference = (address: string): TerminalReference => ({
  environmentId: ENVIRONMENT,
  coreId: "core-1",
  address,
});

export const roots: string[] = [];

export function unused(): never {
  throw new Error("这个测试用不到。");
}

export function fakeLanding(path = "/tmp/core 终端/sigo-clipboard.png"): {
  events: string[];
  open: OpenImageLanding;
  hold(): void;
  release(): void;
} {
  const events: string[] = [];
  let release: (() => void) | undefined;
  let holding = false;
  const open: OpenImageLanding = async (route, name, total) => {
    events.push(`open ${route.address} pid${route.pid} ${name} ${total}`);
    return {
      async chunk(offset, data) {
        if (holding) await new Promise<void>((resolve) => (release = resolve));
        holding = false;
        events.push(`chunk ${offset}+${data.length}`);
      },
      async finish() {
        events.push("finish");
        return { path };
      },
      close: () => events.push("close"),
    };
  };
  return {
    events,
    open,
    hold: () => {
      holding = true;
    },
    release: () => release?.(),
  };
}

export const DIAGNOSTIC_WRITE_TIME = 1770000000000.5;

export function fakeCore(
  outputs: Record<string, Uint8Array[]>,
  openImageLanding?: OpenImageLanding,
  /** When given, observe streams for these terminals end after sending bytes, and `terminal.get` returns this state (stream dropped while live vs terminal exited). */
  streamEnds?: Record<string, "live" | "finished">,
  /** When given, awaited between chunks (simulating incremental reads from the core socket, one event-loop turn per chunk). */
  between?: () => Promise<void>,
  /** When true, input bytes written after takeover are echoed back verbatim as that terminal's output. */
  echoes = false,
  /** Core PTY instance identity reported to observe routes. */
  routeIdentity: { readonly pid: number; readonly createdMs: number } = { pid: 41, createdMs: 7 },
): {
  written: { address: string; command: string }[];
  released: string[];
  history: { address: string; lines: number | undefined }[];
  echo(address: string, data: Uint8Array): void;
  hold(address: string): void;
  release(address: string): void;
  channels: TerminalDataChannels;
} {
  /** Open core channels per address: echoes reach every channel of the terminal, like core's fan-out. */
  const listeners = new Map<string, Set<{ queue: Uint8Array[]; wake?: () => void }>>();
  const echo = (address: string, data: Uint8Array) => {
    for (const listener of listeners.get(address) ?? []) listener.queue.push(data);
    // Echo returns two event-loop turns later (real core goes through PTY and program), not in the same batch as this input's receipt.
    setImmediate(() =>
      setImmediate(() => {
        for (const listener of listeners.get(address) ?? []) listener.wake?.();
      }),
    );
  };
  async function* live(address: string, signal: AbortSignal) {
    const listener: { queue: Uint8Array[]; wake?: () => void } = { queue: [] };
    const set = listeners.get(address) ?? new Set();
    listeners.set(address, set);
    set.add(listener);
    const aborted = new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    try {
      while (!signal.aborted) {
        for (const data of listener.queue.splice(0)) yield { kind: "data" as const, data };
        await Promise.race([aborted, new Promise<void>((resolve) => (listener.wake = resolve))]);
      }
    } finally {
      set.delete(listener);
    }
  }
  /** Hold core's openActive per address (simulating 230-280 ms takeover on real core); `release` unblocks it. */
  const held = new Map<string, Promise<void>>();
  const releases = new Map<string, () => void>();
  const written: { address: string; command: string }[] = [];
  const released: string[] = [];
  /** History line count requested per observe call (undefined if not requested). */
  const history: { address: string; lines: number | undefined }[] = [];
  const core: CoreSession = {
    coreId: "core-1",
    name: "core",
    directory: {
      terminals: Object.keys(outputs).map((address) => ({ address, state: "live" })),
    },
    async *observe(address, signal, onRoute, options) {
      history.push({ address, lines: options?.history });
      try {
        onRoute?.({
          socket: "/core.sock",
          coreId: "core-1",
          address,
          pid: routeIdentity.pid,
          createdMs: routeIdentity.createdMs,
        });
        yield { kind: "resize", cols: 80, rows: 24 };
        for (const data of outputs[address] ?? []) {
          yield { kind: "data", data };
          await between?.();
        }
        if (streamEnds?.[address]) return;
        yield* live(address, signal);
      } finally {
        released.push(address);
      }
    },
    async openActive(address, grid, signal, onRoute) {
      await held.get(address);
      onRoute?.({
        socket: "/core.sock",
        coreId: "core-1",
        address,
        pid: routeIdentity.pid,
        createdMs: routeIdentity.createdMs,
      });
      written.push({ address, command: `resize ${grid.cols}x${grid.rows}` });
      return {
        send(command) {
          if (echoes && command.kind === "data") echo(address, command.data);
          written.push({
            address,
            command:
              command.kind === "data" || command.kind === "automatic"
                ? `${command.kind} ${Buffer.from(command.data).toString("hex")}`
                : command.kind === "facts"
                  ? `facts ${JSON.stringify(command.display)}`
                  : `resize ${command.cols}x${command.rows}`,
          });
          if (command.kind === "data") command.onWritten?.(DIAGNOSTIC_WRITE_TIME);
          return true;
        },
        events: live(address, signal),
      };
    },
    readDirectory: unused,
    documents: unused,
    terminal: streamEnds
      ? async (address) => ({ address, state: streamEnds[address] ?? "finished" })
      : unused,
    exec: unused,
    run: unused,
    kill: unused,
    label: unused,
    screen: unused,
    input: unused,
  };
  class OneCore extends CoreSessions {
    override async find(coreId: string) {
      return coreId === core.coreId ? core : undefined;
    }
  }
  const coreSessions = new OneCore([]);
  const terminalControl = new TerminalControl(coreSessions, ENVIRONMENT);
  return {
    written,
    released,
    history,
    echo,
    hold(address: string) {
      held.set(address, new Promise((resolve) => releases.set(address, resolve)));
    },
    release: (address: string) => releases.get(address)?.(),
    channels: new TerminalDataChannels({
      terminalControl,
      ...(openImageLanding && { openImageLanding }),
    }),
  };
}

export function ownerAccess(): WorkbenchAccess & { end(): void } {
  const lifetime = new AbortController();
  return {
    controlScopeId: "owner:session-1",
    holder: () => ({ kind: "computer" }),
    active: () => !lifetime.signal.aborted,
    mayControl: () => !lifetime.signal.aborted,
    authorize: () => undefined,
    watch(controller) {
      const abort = () => controller.abort();
      lifetime.signal.addEventListener("abort", abort, { once: true });
      return () => lifetime.signal.removeEventListener("abort", abort);
    },
    end: () => lifetime.abort(),
  };
}

export function peer(): {
  records: DownstreamRecord[];
  ended: string[];
  closed: Promise<string>;
  transport: RecordTransport;
  output(mountId: number): string;
} {
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const records: DownstreamRecord[] = [];
  const ended: string[] = [];
  let resolveClosed: (reason: string) => void = () => undefined;
  const closed = new Promise<string>((resolve) => (resolveClosed = resolve));
  return {
    records,
    ended,
    /** Resolves with the close reason when the channel closes; waits on the event without advancing a (possibly fake) clock. */
    closed,
    transport: {
      send(bytes: Uint8Array) {
        records.push(...reader.push(bytes));
        return 0;
      },
      drained: () => Promise.resolve(),
      close(reason: string) {
        ended.push(reason);
        resolveClosed(reason);
      },
    },
    /** Terminal bytes received by a mount (concatenated, hex). */
    output(mountId: number) {
      return Buffer.concat(
        records.flatMap((record) =>
          record.kind === "output" && record.mountId === mountId ? [record.data] : [],
        ),
      ).toString("hex");
    },
  };
}

export const send = (
  channel: { receive(bytes: Uint8Array): void },
  ...records: UpstreamRecord[]
): void => channel.receive(encodeTerminalRecords(records));
