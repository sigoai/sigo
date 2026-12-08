// Shared core for terminal acceptance tests: when SIGO_TEST_HC is set, starts an isolated real core (temporary HOME/XDG, explicit HC_SOCKET) to run the probe;
// otherwise uses the protocol fixture to simulate the same t7 terminal. captureScreen reads text drawn by xterm onto the canvas.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Page } from "@playwright/test";

import { terminalRerunReceiptSchema } from "#test-fixtures/terminals-contract";

const probe = fileURLToPath(new URL("../../docs/prototypes/dual-viewer/probe.py", import.meta.url));
const hc = process.env.SIGO_TEST_HC;
const flood = fileURLToPath(new URL("./flood.py", import.meta.url));
const directViewer = fileURLToPath(new URL("./direct-viewer.py", import.meta.url));

function parseLaunchedTerminal(json: string) {
  return terminalRerunReceiptSchema.parse(JSON.parse(json));
}

function fixtureFrame(channel: number, kind: number, data: Buffer) {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(channel);
  header[4] = kind;
  header.writeUInt32LE(data.length, 5);
  return Buffer.concat([header, data]);
}

type ProbeMode =
  | "fullscreen"
  | "link"
  | "blocked"
  | "keyboard-events"
  | "bracketed-paste"
  | "grid"
  | "history-keys"
  | "search-history";
// Matches probe.py MODES: fixture modes emit the same byte sequences.
const PROBE_MODES: Record<ProbeMode, readonly [string, string]> = {
  grid: ["", ""],
  blocked: ["", ""],
  fullscreen: ["\x1b[?1049h\x1b[?1000h\x1b[?1006h", ""],
  link: ["", "\r\n\x1b]8;;https://sigo.example/doc\x1b\\docs\x1b]8;;\x1b\\"],
  "keyboard-events": ["\x1b[>11u", ""],
  "bracketed-paste": ["\x1b[?2004h", ""],
  "history-keys": ["", ""],
  "search-history": ["", ""],
};

/** Probe reading: comes from probe.py under real core (`pid` is the probe process); `pid` is undefined under fixture. `keys` is hex of received bytes. */
export interface ProbeReading {
  pid: number | undefined;
  grid: [number, number];
  keys: string;
  tick?: number;
  resizeRedraws?: number;
  /** Number of SIGWINCH signals received by the probe (real core). */
  winches?: number;
  /** PTY cols x rows (`colsxrows`) at the last 16 SIGWINCH events. */
  winchGrids?: string[];
}

/** Agent state reported by fixture t7 (wire facts of OSC 7501) so Inbox shows a markable entry; unsupported on real core. */
export interface FixtureAgent {
  state: string;
  createdMs: number;
  statusMs: number;
  turn: number;
}

/** An `hc machine` target in the fixture: persistent id, local core's name for it, connection state, and default terminals. */
export interface FixtureMachineOption {
  name: string;
  id?: string;
  state?: string;
  since?: number | null;
  why?: string | null;
  terminals?: readonly {
    address: string;
    name?: string;
    cwd?: string;
    title?: string;
    cols?: number;
    rows?: number;
  }[];
  /** Existing shared layout document on the target machine. */
  document?: { version: number; value: unknown };
  /** Result of `machine.exec`; tests for remote repo/files can map paths to a local temp directory. */
  exec?: (request: {
    argv: readonly string[];
    cwd?: string | null;
    env?: Readonly<Record<string, string>>;
    input?: Buffer;
    on?: string;
  }) =>
    | {
        code: number;
        stdout?: string | Buffer;
        stderr?: string | Buffer;
        timedOut?: boolean;
        truncated?: boolean;
      }
    | Promise<{
        code: number;
        stdout?: string | Buffer;
        stderr?: string | Buffer;
        timedOut?: boolean;
        truncated?: boolean;
      }>;
  /** Result of core `file.read` (`on: machine.name`); return `{ errorKind }` to simulate CoreRpcError. */
  readFile?: (request: {
    path: string;
    cwd?: string | null;
    offset?: number;
    limit?: number;
    on?: string;
  }) =>
    | { text: string; first: number; last: number; lines: number }
    | { errorKind: string; message?: string }
    | Promise<
        | { text: string; first: number; last: number; lines: number }
        | { errorKind: string; message?: string }
      >;
}

/**
 * `socketPath` defaults to `<root>/core.sock`; place it under `<XDG_RUNTIME_DIR>/herdr-core/` for desktop local discovery.
 * `mode` sets the probe screen: `fullscreen` enters alt screen and enables SGR mouse reporting like vim; `link` draws an OSC 8 link on the second line.
 * `agent` applies to fixture only: t7 reports that state in the Agent projection.
 */
export async function startCore(
  root: string,
  name: string,
  socketPath = join(root, "core.sock"),
  {
    mode,
    agent,
    probeCwd,
    probeReportsAgent = false,
    extraTerminals = [],
    keepRecoveryProbe = false,
    sceneMarkers = false,
    floods = [],
    delayActiveAttach,
    failRuns = 0,
    loseRunReceipts = 0,
    machines = [],
    loginShell,
  }: {
    mode?: ProbeMode;
    /** Real core only: custom target login environment for terminal and exec tests. */
    loginShell?: string;
    /** Draw a distinct color marker on the second line of each real PTY for full-window pixel acceptance tests. */
    sceneMarkers?: boolean | "continuous" | "one-shot" | "resize-redraw";
    agent?: FixtureAgent;
    /** Startup directory of the primary probe on both the real core and the protocol fixture. */
    probeCwd?: string;
    /** Real core only: report agent status for the primary probe. */
    probeReportsAgent?: boolean;
    /** Extra terminals; can specify startup directory (passed as --cwd on real core, written to terminal.get cwd on fixture). */
    extraTerminals?: readonly (
      | string
      | { name: string; cwd?: string; argv?: string[]; childProbe?: ProbeMode }
    )[];
    /** Start another probe on real core when keep replaces the original process, for independent verification of the new instance. */
    keepRecoveryProbe?: boolean;
    /** Real core only: start flooding terminals by name (flood.py), writing `rate` bytes/sec after `history` lines of scrollback. */
    floods?: readonly { name: string; history: number; rate: number }[];
    /** Protocol fixture can hold the active reply and wait for CLOSE on the corresponding channel. */
    delayActiveAttach?: (address: string, closed: Promise<void>) => Promise<void> | undefined;
    /** Fail the first `failRuns` `terminal.run` replies (simulating shell launch failure); fixture only. */
    failRuns?: number;
    /** Close the RPC session after accepting the first terminal launches; fixture only. */
    loseRunReceipts?: number;
    /** Connected `hc machine` targets (SIGO-200); fixture only. `state` can be mutated within tests. */
    machines?: readonly FixtureMachineOption[];
  } = {},
) {
  const sceneModes = {
    continuous: "scene-live",
    "one-shot": "scene-once",
    "resize-redraw": "scene-resize",
  };
  const sceneMode = typeof sceneMarkers === "string" ? sceneModes[sceneMarkers] : "scene";
  const [prefix, suffix] = mode ? PROBE_MODES[mode] : ["", ""];
  mkdirSync(root, { mode: 0o700 });
  const monitor = join(root, "probe.sock");
  const env = {
    PATH: process.env.PATH,
    ...(loginShell && { SHELL: loginShell }),
    HOME: root,
    HC_SESSION: basename(root),
    HC_SOCKET: socketPath,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const run = (...args: string[]) =>
    execFileSync(hc ?? "hc", args, {
      env,
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
    });

  if (hc) {
    const recoveryMonitor = keepRecoveryProbe ? join(root, "r.sock") : undefined;
    if (recoveryMonitor) {
      const config = join(root, "herdr-core");
      mkdirSync(config, { recursive: true });
      writeFileSync(
        join(config, "config.toml"),
        `shell = ${JSON.stringify(["python3", probe, recoveryMonitor, ...(mode ? [mode] : [])])}\n`,
      );
    }
    try {
      run("server", "start");
      for (let index = 1; index < 7; index++) {
        run("run", "--bg", "--no-parent", "--no-notify", "/usr/bin/true");
      }
      const { address } = parseLaunchedTerminal(
        run(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          ...(probeCwd ? ["--cwd", probeCwd] : []),
          "--name",
          name,
          "python3",
          probe,
          monitor,
          ...(sceneMarkers ? [sceneMode, "0"] : mode || probeReportsAgent ? [mode ?? ""] : []),
          ...(probeReportsAgent ? ["--report-agent"] : []),
        ),
      );
      expect(address).toBe("t7");
      const extraAddresses = extraTerminals.map((extra, index) => {
        const label = typeof extra === "string" ? extra : extra.name;
        const cwd = typeof extra === "string" ? undefined : extra.cwd;
        const child = typeof extra === "string" ? undefined : extra.childProbe;
        const { address } = parseLaunchedTerminal(
          run(
            "run",
            "--bg",
            ...(child ? ["--parent", "t7"] : ["--no-parent"]),
            "--no-notify",
            ...(cwd ? ["--cwd", cwd] : []),
            "--name",
            label,
            "python3",
            probe,
            join(root, `p${index}.sock`),
            ...(child
              ? [child, "--report-agent", "--peek-markers"]
              : sceneMarkers
                ? [sceneMode, String(index + 1)]
                : []),
          ),
        );
        return address;
      });
      const floodAddresses = floods.map(({ name: label, history, rate }) => {
        const { address } = parseLaunchedTerminal(
          run(
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "--name",
            label,
            "python3",
            flood,
            String(history),
            String(rate),
            join(root, `${label}.bytes`),
          ),
        );
        return address;
      });
      return {
        socketPath,
        extraAddresses,
        floodAddresses,
        serverStatus: () => run("server", "status", "--json"),
        /** Cumulative bytes actually written to PTY so far by flooding terminal `name` (flood.py logs every 0.5s). */
        floodBytes: (label: string) => {
          try {
            return Number(readFileSync(join(root, `${label}.bytes`), "utf8"));
          } catch {
            return 0;
          }
        },
        /** Read the probe of the index-th extra terminal (`extraTerminals` order). */
        probeExtra: (index: number): Promise<ProbeReading> =>
          readProbe(join(root, `p${index}.sock`)),
        runChild: (parent: string | null, name: string, argv: readonly string[]) => {
          const { address } = parseLaunchedTerminal(
            run(
              "run",
              "--bg",
              ...(parent === null ? ["--no-parent"] : ["--parent", parent]),
              "--no-notify",
              "--name",
              name,
              ...argv,
            ),
          );
          return address;
        },
        monitor,
        recoveryMonitor,
        writeOutput: undefined,
        runs: undefined,
        update: (value: string) => run("keys", "t7", value),
        /** Read t7 probe: pid, PTY dimensions, and received keystrokes. */
        probe: (): Promise<ProbeReading> => readProbe(monitor),
        /** `hc get --json`: terminal state, labels, etc. in core. */
        get: (address: string) =>
          JSON.parse(run("get", address, "--json")) as {
            state: string;
            labels?: Record<string, string>;
          },
        direct: (cols: number, rows: number) =>
          spawn("python3", [directViewer, hc, "t7", String(cols), String(rows)], {
            env,
            cwd: root,
            stdio: ["pipe", "pipe", "inherit"],
          }),
        /** Simulate core dropping subscriptions (restarting core): document stays, subscription connections close, and clients resync on reconnect. */
        disconnect: () => run("server", "restart"),
        /** Real core does not expose subscriber counts; only the protocol fixture provides them. */
        documentSubscribers: () => undefined,
        dedicatedDocumentSubscribers: () => undefined,
        reportAgent: undefined,
        setMachineState: undefined,
        setMachineIdentity: undefined,
        addMachineTerminal: undefined,
        targetProbe: undefined,
        writeTargetOutput: undefined,
        machineAddresses: undefined,
        writeMachineDocument: undefined,
        resizeTerminal: undefined,
        stop: () => stopCoreAndWait(run),
      };
    } catch (error) {
      try {
        run("server", "stop");
      } catch {
        // Startup may fail before the isolated core opens its socket.
      }
      throw error;
    }
  }

  let keys = "";
  const targetKeys = new Map<string, string>();
  let document = { version: 0, value: null as unknown };
  // Connections subscribed to shared documents (SIGO-196): send `event` after doc.set (name and version only, matching core).
  type EventSub = { framed: boolean; channel: number | null };
  const docSubscribers = new Map<Socket, EventSub & { docs: readonly string[] }>();
  let seq = 0;
  function docMatches(name: string, pattern: string) {
    return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
  }
  // Terminals opened via terminal.run: addresses start at t8 and share the same fixture output as t7.
  type FixtureTerminal = {
    address: string;
    name: string | null;
    state: "live" | "finished";
    argv?: string[];
    cwd?: string | null;
    labels?: Record<string, string>;
    title?: string;
    cols?: number;
    rows?: number;
    exitCode?: number | null;
    finishedAt?: number | null;
  };
  const extra = extraTerminals.map((terminal, index): FixtureTerminal => ({
    address: `t${index + 8}`,
    name: typeof terminal === "string" ? terminal : terminal.name,
    state: "live",
    ...(typeof terminal !== "string" && terminal.cwd && { cwd: terminal.cwd }),
    // argv is fixture-only: terminal.list includes it so Companion identifies the program (tab title).
    ...(typeof terminal !== "string" && terminal.argv && { argv: terminal.argv }),
  }));
  const probeTerminal: FixtureTerminal = {
    address: "t7",
    name,
    state: "live",
    ...(probeCwd && { cwd: probeCwd }),
  };
  const terminals: FixtureTerminal[] = [probeTerminal, ...extra];
  const agentFacts = new Map<
    string,
    {
      reported: true;
      status: { state: string; app?: string; kind?: string; msg?: string; title?: string } | null;
      created_ms: number;
      status_ms: number | null;
      turn: number;
    }
  >();
  if (agent) {
    agentFacts.set("t7", {
      reported: true,
      status: { state: agent.state, app: "fixture", title: name },
      created_ms: agent.createdMs,
      status_ms: agent.statusMs,
      turn: agent.turn,
    });
  }
  const terminalAgentFacts = (terminal: FixtureTerminal) => {
    const facts = agentFacts.get(terminal.address);
    return {
      ...(terminal === probeTerminal || facts ? { foreground: { cwd: terminal.cwd ?? root } } : {}),
      ...facts,
    };
  };
  const runs: FixtureTerminal[] = [];
  // Monotonically increasing addresses: never reuse old addresses after rm, so a new terminal cannot replace a reclaimed one and mask reclamation assertions.
  let nextAddress = 8 + extra.length;
  type FixtureMachine = {
    name: string;
    id: string;
    state: string;
    since: number | null;
    why: string | null;
    terminals: FixtureTerminal[];
    exec: FixtureMachineOption["exec"];
    readFile: FixtureMachineOption["readFile"];
    document?: { version: number; value: unknown } | undefined;
  };
  function machineTerminal(terminal: {
    address: string;
    name?: string;
    cwd?: string;
    title?: string;
    cols?: number;
    rows?: number;
  }): FixtureTerminal {
    const value: FixtureTerminal = {
      address: terminal.address,
      name: terminal.name ?? null,
      state: "live",
      labels: {},
      cols: terminal.cols ?? 200,
      rows: terminal.rows ?? 120,
    };
    if (terminal.cwd !== undefined) value.cwd = terminal.cwd;
    if (terminal.title) value.title = terminal.title;
    return value;
  }
  const machineState: FixtureMachine[] = machines.map((machine, index) => ({
    name: machine.name,
    id: machine.id ?? `machine-core-${index + 1}`,
    state: machine.state ?? "connected",
    since: machine.since ?? null,
    why: machine.why ?? null,
    terminals: (machine.terminals ?? [{ address: "t1", name: `${machine.name}-shell` }]).map(
      machineTerminal,
    ),
    exec: machine.exec,
    readFile: machine.readFile,
    document: machine.document,
  }));
  let nextMachineAddress = 2;
  /** Split `machine/t7`: no prefix means a local terminal. */
  function locate(address: unknown) {
    if (typeof address !== "string") return undefined;
    const slash = address.indexOf("/");
    if (slash < 0) {
      return { machine: undefined, local: address, address };
    }
    const machine = machineState.find(({ name: label }) => label === address.slice(0, slash));
    if (!machine) return undefined;
    return { machine, local: address.slice(slash + 1), address };
  }
  // Injected launch failures: consumed one at a time and then recovers, to verify retries.
  let failures = failRuns;
  let lostReceipts = loseRunReceipts;
  let size = { cols: 80, rows: 24 };
  interface FixtureViewer {
    readonly socket: Socket;
    readonly channel: number;
    readonly address: string;
    readonly observe: boolean;
    readonly machine: string | undefined;
    readonly closeFromServer: () => void;
  }
  /** All attached terminal channels (`observe` and `active`/`presize`), multiplexed across one or more connections. */
  const attachedViewers = new Set<FixtureViewer>();
  /** Observe channels receiving live screen output and RESIZE notifications. */
  const observeViewers = new Set<FixtureViewer>();
  /** Last PTY grid per terminal address: each address is its own PTY, like separate terminals in core. */
  const grids = new Map<string, typeof size>();
  function paintViewer(viewer: FixtureViewer) {
    if (viewer.socket.destroyed) return;
    viewer.socket.write(
      fixtureFrame(
        viewer.channel,
        0,
        Buffer.from(
          prefix + "\x1b[2J\x1b[HKEYS[" + Buffer.from(keys).toString("hex") + "]" + suffix,
        ),
      ),
    );
  }
  /**
   * Resize one terminal's PTY: only that terminal's viewers get the RESIZE notification, and the probe redraws only when the grid
   * actually changed (a same-size TIOCSWINSZ raises no SIGWINCH). Repainting every viewer on any resize let one page's late
   * takeover or pane resize clear output another terminal had just been sent, which slow software-rendered runners hit (SIGO-357).
   */
  function resizeViewers(address: string, grid: typeof size) {
    const previous = grids.get(address) ?? size;
    const changed = previous.cols !== grid.cols || previous.rows !== grid.rows;
    grids.set(address, grid);
    size = grid;
    const payload = Buffer.alloc(4);
    payload.writeUInt16LE(grid.cols);
    payload.writeUInt16LE(grid.rows, 2);
    for (const viewer of observeViewers) {
      if (viewer.address !== address || viewer.machine || viewer.socket.destroyed) continue;
      viewer.socket.write(fixtureFrame(viewer.channel, 3, payload));
      if (changed) paintViewer(viewer);
    }
  }
  const sockets = new Set<Socket>();
  const terminalSubscribers = new Map<Socket, EventSub>();
  function sendEventNotification(socket: Socket, sub: EventSub, payload: object) {
    if (socket.destroyed) return;
    const json = JSON.stringify(payload);
    // Matches real hc: dedicated event channels are line-delimited JSON byte streams ending with a newline; control channel 0 stays one message per frame.
    const channel = sub.channel ?? 0;
    socket.write(
      sub.framed
        ? fixtureFrame(channel, 0, Buffer.from(channel ? `${json}\n` : json))
        : `${json}\n`,
    );
  }
  function snapshotTerminals() {
    return [
      ...terminals.map((terminal) => ({
        ...terminal,
        ...terminalAgentFacts(terminal),
        ...(terminal.state === "finished" && {
          exit_code: terminal.exitCode ?? 0,
          ...(terminal.finishedAt != null && { finished_ms: terminal.finishedAt }),
        }),
      })),
      // `hc machine` terminals are also emitted via the local core's subscription with a machine prefix (SIGO-200);
      // omitted when the remote core is disconnected.
      ...machineState.flatMap((machine) =>
        machine.state === "connected"
          ? machine.terminals.map((terminal) => ({
              address: `${machine.name}/${terminal.address}`,
              name: terminal.name,
              state: terminal.state,
              ...(terminal.cwd && { foreground: { cwd: terminal.cwd } }),
              ...(terminal.title && { title: terminal.title }),
              ...(terminal.state === "finished" && {
                exit_code: terminal.exitCode ?? 0,
                ...(terminal.finishedAt != null && { finished_ms: terminal.finishedAt }),
              }),
            }))
          : [],
      ),
    ];
  }
  function broadcastTerminalEvent(type: string, terminal: string, data: unknown) {
    const payload = {
      jsonrpc: "2.0",
      method: "event",
      params: { seq: ++seq, type, terminal, data },
    };
    for (const [subscriber, sub] of terminalSubscribers) {
      sendEventNotification(subscriber, sub, payload);
    }
  }
  function formatMachines() {
    return machineState.map((machine) => ({
      name: machine.name,
      id: machine.id,
      state: machine.state,
      since_ms: machine.since,
      why: machine.why,
      host: "fixture-machine",
      // Fixture does not represent any real hc version: avoid hardcoding the current version so upgrading hc does not drift this fact.
      version: "0.0.0-fixture",
      target: "fixture",
      session: null,
      temporary: false,
      via: false,
      keeps_running_after_logout: null,
      logout_linger_user: null,
    }));
  }
  const fixture = createServer((socket) => {
    sockets.add(socket);
    const socketViewers = new Map<number, FixtureViewer>();
    // Clients (e.g. Companion after a relay tunnel closes) may disconnect before a reply; write failure is not a fixture error.
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      sockets.delete(socket);
      for (const viewer of socketViewers.values()) {
        attachedViewers.delete(viewer);
        observeViewers.delete(viewer);
      }
      socketViewers.clear();
      docSubscribers.delete(socket);
      terminalSubscribers.delete(socket);
    });
    let framed = false;
    let nextChannel = 1;
    const observeChannels = new Set<number>();
    const activeChannels = new Set<number>();
    const channelAddress = new Map<number, string>();
    const activeCloses = new Map<number, () => void>();
    let pending = Buffer.alloc(0);
    socket.on("data", async (chunk) => {
      if (typeof chunk === "string") {
        socket.destroy(new TypeError("core 协议夹具只接收字节流。"));
        return;
      }
      pending = Buffer.concat([pending, chunk]);
      while (pending.length) {
        const newline = framed ? -1 : pending.indexOf(10);
        if (framed && pending.length < 9) return;
        const length = framed ? pending.readUInt32LE(5) : newline;
        if (length < 0 || pending.length < length + (framed ? 9 : 1)) return;
        const payload = pending.subarray(framed ? 9 : 0, framed ? 9 + length : length);
        const channel = framed ? pending.readUInt32LE() : 0;
        const kind = framed ? pending[4] : 0;
        pending = pending.subarray(length + (framed ? 9 : 1));
        if (channel !== 0) {
          if (activeChannels.has(channel) && kind === 0) {
            const text = payload.toString();
            keys += text;
            const addr = channelAddress.get(channel);
            if (addr) targetKeys.set(addr, (targetKeys.get(addr) ?? "") + text);
            for (const viewer of observeViewers) paintViewer(viewer);
          } else if (activeChannels.has(channel) && kind === 3) {
            const addr = channelAddress.get(channel);
            if (addr) {
              resizeViewers(addr, {
                cols: payload.readUInt16LE(),
                rows: payload.readUInt16LE(2),
              });
            }
          } else if (kind === 2) {
            // Client closed a channel (release takeover, close observe stream, unsubscribe).
            const wasActive = activeChannels.delete(channel);
            const wasObserve = observeChannels.delete(channel);
            const existingViewer = socketViewers.get(channel);
            if (existingViewer) {
              socketViewers.delete(channel);
              attachedViewers.delete(existingViewer);
              observeViewers.delete(existingViewer);
            }
            channelAddress.delete(channel);
            activeCloses.get(channel)?.();
            activeCloses.delete(channel);
            if ((wasActive || wasObserve) && !socket.destroyed) {
              socket.write(fixtureFrame(channel, 2, Buffer.alloc(0)));
            }
            const termSub = terminalSubscribers.get(socket);
            if (termSub?.channel === channel) {
              terminalSubscribers.delete(socket);
              socket.write(fixtureFrame(channel, 2, Buffer.alloc(0)));
            }
            const docSub = docSubscribers.get(socket);
            if (docSub?.channel === channel) {
              docSubscribers.delete(socket);
              socket.write(fixtureFrame(channel, 2, Buffer.alloc(0)));
            }
          } else if (activeChannels.has(channel)) {
            // Credit, focus, display facts (FACTS, SIGO-193 cell pixels), and auto-responses on the takeover channel: ignored by fixture.
            expect([1, 4, 5, 6]).toContain(kind);
          } else if (observeChannels.has(channel)) {
            expect(kind).toBe(1);
          }
          continue;
        }
        const { id, method, params } = JSON.parse(payload.toString());
        const reply = (result: object) => {
          const json = JSON.stringify({ jsonrpc: "2.0", id, result });
          socket.write(framed ? fixtureFrame(0, 0, Buffer.from(json)) : json + "\n");
        };
        // When a machine target is unreachable, reply `unavailable` like core: attach/get/label cannot proceed and the client shows disconnected.
        const fail = (kind: string) => {
          const json = JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32000, data: { kind } },
          });
          socket.write(framed ? fixtureFrame(0, 0, Buffer.from(json)) : json + "\n");
        };
        if (method === "hello") {
          reply({
            core: { id: name },
            generation: 1,
            framed: params.framed === true,
          });
          framed = params.framed === true;
        } else if (method === "terminal.list") {
          const listed = (terminal: FixtureTerminal, remote: FixtureMachine | undefined) => ({
            address: remote ? `${remote.name}/${terminal.address}` : terminal.address,
            name: terminal.name,
            state: terminal.state,
            ...(terminal.cwd ? { cwd: terminal.cwd } : {}),
            ...(terminal.title ? { title: terminal.title } : {}),
            ...(terminal.argv ? { argv: terminal.argv } : {}),
            ...(terminal.labels ? { labels: terminal.labels } : {}),
            ...(terminal.state === "finished" && {
              exit_code: terminal.exitCode ?? 0,
              ...(terminal.finishedAt != null && { finished_ms: terminal.finishedAt }),
            }),
            ...(!remote && agentFacts.get(terminal.address)?.status
              ? { status: agentFacts.get(terminal.address)?.status }
              : {}),
          });
          reply({
            terminals: [
              ...terminals
                .filter(({ state }) => params.all === true || state === "live")
                .map((terminal) => listed(terminal, undefined)),
              ...machineState.flatMap((machine) =>
                machine.state === "connected"
                  ? machine.terminals
                      .filter(({ state }) => params.all === true || state === "live")
                      .map((terminal) => listed(terminal, machine))
                  : [],
              ),
            ],
            machines: formatMachines(),
          });
        } else if (method === "machine.list") {
          reply({ machines: formatMachines() });
        } else if (method === "terminal.run") {
          if (failures > 0) {
            failures -= 1;
            fail("spawn_failed");
            continue;
          }
          const targetMachine =
            typeof params.on === "string"
              ? machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (
            typeof params.on === "string" &&
            (!targetMachine || targetMachine.state !== "connected")
          ) {
            fail("unavailable");
            continue;
          }
          const terminal: FixtureTerminal = {
            address: targetMachine ? `t${nextMachineAddress++}` : `t${nextAddress++}`,
            name: params.name ?? null,
            state: "live",
            argv: params.argv,
            cwd: params.cwd,
            labels: params.labels,
          };
          (targetMachine?.terminals ?? terminals).push(terminal);
          if (!targetMachine) runs.push(terminal);
          const fullAddress = targetMachine
            ? `${targetMachine.name}/${terminal.address}`
            : terminal.address;
          if (lostReceipts > 0) {
            lostReceipts -= 1;
            socket.destroy();
          } else {
            reply({ address: fullAddress });
          }
          broadcastTerminalEvent("created", fullAddress, {
            address: fullAddress,
            name: terminal.name,
            state: terminal.state,
            ...(terminal.cwd ? { cwd: terminal.cwd } : {}),
            ...(terminal.title ? { title: terminal.title } : {}),
            labels: terminal.labels ?? {},
          });
        } else if (method === "terminal.kill" || method === "terminal.rm") {
          const located = locate(params.terminal);
          const pool = located?.machine ? located.machine.terminals : terminals;
          const index = pool.findIndex(
            ({ address }) => address === (located?.local ?? params.terminal),
          );
          const terminal = pool[index];
          if (!terminal) {
            fail("not_found");
            continue;
          }
          const fullAddress = located?.address ?? terminal.address;
          if (method === "terminal.kill") {
            terminal.state = "finished";
            terminal.exitCode = 0;
            terminal.finishedAt = Date.now();
            reply(terminal);
            broadcastTerminalEvent("finished", fullAddress, {
              exit_code: terminal.exitCode,
              finished_ms: terminal.finishedAt,
              reason: "killed",
              signal: "SIGKILL",
            });
          } else {
            pool.splice(index, 1);
            reply({ removed: terminal.address });
            broadcastTerminalEvent("removed", fullAddress, null);
          }
        } else if (method === "terminal.label") {
          // Parked pane clears shared labels (SIGO-197): `key=` removes, others set.
          const located = locate(params.terminal);
          if (located?.machine && located.machine.state !== "connected") {
            fail("unavailable");
            continue;
          }
          const terminal = (located?.machine ? located.machine.terminals : terminals).find(
            ({ address }) => address === (located?.local ?? params.terminal),
          );
          if (!terminal) {
            fail("not_found");
            continue;
          }
          const labels = { ...terminal.labels };
          for (const [key, value] of Object.entries(params.labels as Record<string, string>)) {
            if (value) labels[key] = value;
            else delete labels[key];
          }
          terminal.labels = labels;
          reply({ address: terminal.address, state: terminal.state, labels });
          broadcastTerminalEvent("labels", located?.address ?? terminal.address, { labels });
        } else if (method === "events.subscribe") {
          // Companion's shared live projection and Agent projection subscription: supports framed dedicated event channel (channel >= 1) with plain fallback.
          // Document-only subscriptions (SIGO-196) return an empty terminal snapshot per core's rule, then emit a doc event on each doc.set.
          const docs = Array.isArray(params.docs) ? (params.docs as string[]) : [];
          const documentOnly = docs.length > 0;
          const eventChannel = framed ? nextChannel++ : null;
          if (documentOnly) docSubscribers.set(socket, { framed, channel: eventChannel, docs });
          else terminalSubscribers.set(socket, { framed, channel: eventChannel });
          reply({
            channel: eventChannel,
            seq,
            terminals: documentOnly ? [] : snapshotTerminals(),
          });
        } else if (method === "terminal.get") {
          // Facts for a single terminal (rerun reuses argv, cwd, name, and labels of a finished terminal).
          const located = locate(params.terminal);
          if (located?.machine && located.machine.state !== "connected") {
            fail("unavailable");
            continue;
          }
          const terminal = (located?.machine ? located.machine.terminals : terminals).find(
            ({ address }) => address === (located?.local ?? params.terminal),
          );
          if (!terminal) {
            fail("not_found");
            continue;
          }
          reply({
            address: located?.machine
              ? `${located.machine.name}/${terminal.address}`
              : terminal.address,
            name: terminal.name,
            state: terminal.state,
            argv: terminal.argv ?? ["/bin/sh"],
            ...(terminal.cwd != null && { cwd: terminal.cwd }),
            cols: terminal.cols ?? size.cols,
            rows: terminal.rows ?? size.rows,
            labels: terminal.labels ?? {},
            keep: false,
            ...(!located?.machine ? terminalAgentFacts(terminal) : {}),
            ...(terminal.state === "finished" && {
              exit_code: terminal.exitCode ?? 0,
              ...(terminal.finishedAt != null && { finished_ms: terminal.finishedAt }),
            }),
          });
        } else if (method === "machine.exec") {
          const machine =
            typeof params.on === "string"
              ? machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (typeof params.on === "string" && (!machine || machine.state !== "connected")) {
            fail("machine_unknown");
            continue;
          }
          const execParams = {
            ...params,
            ...(typeof params.input === "string" && {
              input: Buffer.from(params.input, "base64"),
            }),
          };
          const result = machine?.exec
            ? await machine.exec(execParams)
            : { code: 1, stdout: "", stderr: "" };
          reply({
            code: result.code,
            stdout: Buffer.isBuffer(result.stdout)
              ? result.stdout.toString("base64")
              : Buffer.from(result.stdout ?? "").toString("base64"),
            stderr: Buffer.isBuffer(result.stderr)
              ? result.stderr.toString("base64")
              : Buffer.from(result.stderr ?? "").toString("base64"),
            timed_out: result.timedOut === true,
            truncated: result.truncated === true,
          });
        } else if (method === "file.read") {
          const machine =
            typeof params.on === "string"
              ? machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (typeof params.on === "string" && (!machine || machine.state !== "connected")) {
            fail("machine_unknown");
            continue;
          }
          if (!machine?.readFile) {
            fail("unavailable");
            continue;
          }
          const readResult = await machine.readFile(params);
          if ("errorKind" in readResult) {
            fail(readResult.errorKind);
            continue;
          }
          reply(readResult);
        } else if (method === "doc.get") {
          expect(params.name).toBe("herdr-app");
          const machine =
            typeof params.on === "string"
              ? machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (typeof params.on === "string" && (!machine || machine.state !== "connected")) {
            fail("unavailable");
            continue;
          }
          reply(machine ? (machine.document ?? { version: 0, value: null }) : document);
        } else if (method === "doc.set") {
          expect(params.name).toBe("herdr-app");
          const machine =
            typeof params.on === "string"
              ? machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (typeof params.on === "string" && (!machine || machine.state !== "connected")) {
            fail("unavailable");
            continue;
          }
          if (machine) {
            const current = machine.document ?? { version: 0, value: null };
            if (params.version !== current.version) {
              fail("conflict");
              continue;
            }
            machine.document = { version: current.version + 1, value: params.value };
            reply({ version: machine.document.version });
            continue;
          }
          if (params.version !== document.version) {
            fail("conflict");
          } else {
            document = { version: document.version + 1, value: params.value };
            reply({ version: document.version });
            seq += 1;
            const docPayload = {
              jsonrpc: "2.0",
              method: "event",
              params: {
                seq,
                type: "doc",
                terminal: "",
                data: { name: "herdr-app", version: document.version },
              },
            };
            for (const [subscriber, sub] of docSubscribers)
              if (sub.docs.some((pattern) => docMatches("herdr-app", pattern)))
                sendEventNotification(subscriber, sub, docPayload);
            for (const [subscriber, sub] of terminalSubscribers)
              sendEventNotification(subscriber, sub, docPayload);
          }
        } else if (method === "terminal.keys" || method === "terminal.send") {
          const target = terminals.find(({ address }) => address === params.terminal);
          if (!target) {
            fail("not_found");
            continue;
          }
          if (target.state !== "live") {
            fail("finished");
            continue;
          }
          if (method === "terminal.keys") {
            const list: unknown = params.keys;
            if (Array.isArray(list)) {
              for (const item of list) {
                if (typeof item === "string") keys += item === "enter" ? "\r" : item;
              }
            }
          } else if (typeof params.text === "string") {
            keys += `${params.text}\r`;
          }
          for (const viewer of observeViewers) paintViewer(viewer);
          reply({ status: null, turn: 0 });
        } else if (method === "terminal.read") {
          const located = locate(params.terminal);
          if (located?.machine && located.machine.state !== "connected") {
            fail("unavailable");
            continue;
          }
          const terminal = (located?.machine ? located.machine.terminals : terminals).find(
            ({ address }) => address === (located?.local ?? params.terminal),
          );
          if (!terminal) {
            fail("not_found");
            continue;
          }
          reply({ text: "" });
        } else {
          expect(method).toBe("terminal.attach");
          const attached = locate(params.terminal);
          if (attached?.machine && attached.machine.state !== "connected") {
            fail("unavailable");
            continue;
          }
          const machineTerminal = attached?.machine
            ? attached.machine.terminals.find(({ address }) => address === attached.local)
            : undefined;
          // Reply `not_found` like core when terminal does not exist (client skips it; real core never returns a seemingly successful attach).
          if (
            attached?.machine
              ? machineTerminal === undefined
              : !terminals.some(({ address }) => address === params.terminal)
          ) {
            fail("not_found");
            continue;
          }
          // When forwarded via a machine, the remote core does not understand resize notifications: reply false, do not send RESIZE, and observers track size themselves.
          const remote = Boolean(attached?.machine);
          const notifications = remote ? false : params.observe;
          // Only observe channels negotiate resize notifications; active channels (SIGO-180) omit this field, equivalent to false.
          expect(remote || (params.resize_notifications ?? false) === notifications).toBe(true);
          const channel = nextChannel++;
          if (!params.observe && delayActiveAttach) {
            let notifyClose = () => {};
            const closed = new Promise<void>((resolve) => {
              notifyClose = resolve;
            });
            const delay = delayActiveAttach(params.terminal, closed);
            if (delay) {
              activeCloses.set(channel, notifyClose);
              await delay;
              if (socket.destroyed) return;
            }
          }
          reply({
            channel,
            resize_notifications: notifications,
            terminal: {
              address: params.terminal,
              cols: machineTerminal?.cols ?? size.cols,
              rows: machineTerminal?.rows ?? size.rows,
            },
          });
          const grid = Buffer.alloc(4);
          channelAddress.set(channel, params.terminal);
          if (params.observe) observeChannels.add(channel);
          else activeChannels.add(channel);
          const viewerEntry: FixtureViewer = {
            socket,
            channel,
            address: params.terminal,
            observe: Boolean(params.observe),
            machine: attached?.machine?.name,
            closeFromServer: () => {
              socketViewers.delete(channel);
              attachedViewers.delete(viewerEntry);
              observeViewers.delete(viewerEntry);
              observeChannels.delete(channel);
              activeChannels.delete(channel);
              channelAddress.delete(channel);
              activeCloses.get(channel)?.();
              activeCloses.delete(channel);
              if (!socket.destroyed) {
                if (framed) socket.write(fixtureFrame(channel, 2, Buffer.alloc(0)));
                else socket.destroy();
              }
            },
          };
          socketViewers.set(channel, viewerEntry);
          attachedViewers.add(viewerEntry);
          if (params.observe) observeViewers.add(viewerEntry);
          if (!params.observe)
            resizeViewers(params.terminal, { cols: params.cols, rows: params.rows });
          const currentGrid = grids.get(params.terminal) ?? {
            cols: machineTerminal?.cols ?? size.cols,
            rows: machineTerminal?.rows ?? size.rows,
          };
          grid.writeUInt16LE(currentGrid.cols);
          grid.writeUInt16LE(currentGrid.rows, 2);
          if (params.observe && !remote) socket.write(fixtureFrame(channel, 3, grid));
          paintViewer(viewerEntry);
        }
      }
    });
  });
  fixture.listen(socketPath);
  await once(fixture, "listening");
  return {
    socketPath,
    extraAddresses: extra.map(({ address }) => address),
    floodAddresses: [] as string[],
    floodBytes: (_label: string) => 0,
    probeExtra: undefined,
    runChild: undefined,
    monitor: undefined,
    direct: undefined,
    get: undefined,
    /** `terminal.run` calls received by the fixture (new terminals); check real core with `hc ls`. */
    runs,
    /** Simulate core dropping document subscriptions: existing subscription connections close, and new snapshots arrive as usual after reconnect. */
    disconnect() {
      for (const subscriber of docSubscribers.keys()) subscriber.destroy();
      docSubscribers.clear();
      // Notify full-event subscribers to resync machine targets and terminal list.
      seq += 1;
      const missedPayload = {
        jsonrpc: "2.0",
        method: "missed",
        params: { seq, terminals: snapshotTerminals() },
      };
      for (const [subscriber, sub] of terminalSubscribers) {
        sendEventNotification(subscriber, sub, missedPayload);
      }
    },
    /** Current number of subscriptions to core capable of receiving document events (sum of shared full-event and dedicated document subscriptions). */
    documentSubscribers: () => docSubscribers.size + terminalSubscribers.size,
    /** Count only dedicated `events.subscribe({ docs })` connections (should be 0 after SIGO-261 switches to the shared event source). */
    dedicatedDocumentSubscribers: () => docSubscribers.size,
    /** Update Agent state of a protocol fixture terminal; when `notify !== false`, also pushes core's `status` event (without status_ms). */
    reportAgent(
      address: string,
      status: { state: string; app?: string; kind?: string; msg?: string; title?: string } | null,
      options: { turn?: number; statusMs?: number; createdMs?: number; notify?: boolean } = {},
    ) {
      const existing = agentFacts.get(address);
      const next = {
        reported: true as const,
        status,
        created_ms: options.createdMs ?? existing?.created_ms ?? 1_000,
        status_ms: options.statusMs ?? Date.now(),
        turn: options.turn ?? (existing?.turn ?? 0) + 1,
      };
      agentFacts.set(address, next);
      if (options.notify !== false) {
        broadcastTerminalEvent("status", address, {
          records: {},
          reported: true,
          status,
        });
      }
    },
    writeOutput(value: string) {
      for (const viewer of observeViewers) {
        if (!viewer.socket.destroyed) {
          viewer.socket.write(fixtureFrame(viewer.channel, 0, Buffer.from(value)));
        }
      }
    },
    update(value: string) {
      keys += value;
      for (const viewer of observeViewers) paintViewer(viewer);
    },
    /** Change connection state of an `hc machine` target (SIGO-200): used by disconnect, reconnect, and identity-conflict tests. */
    setMachineState(name: string, state: string, since: number | null = null) {
      const machine = machineState.find((candidate) => candidate.name === name);
      if (!machine) throw new Error(`Unknown fixture machine: ${name}`);
      machine.state = state;
      machine.since = since;
      for (const subscriber of docSubscribers.keys()) subscriber.destroy();
      docSubscribers.clear();
      // Notify full-event subscribers to resync machine targets and terminal list.
      seq += 1;
      const missedPayload = {
        jsonrpc: "2.0",
        method: "missed",
        params: { seq, terminals: snapshotTerminals() },
      };
      for (const [subscriber, sub] of terminalSubscribers) {
        sendEventNotification(subscriber, sub, missedPayload);
      }
      // Real core machine disconnect closes forwarded channels; close only channels for that machine without destroying local/sibling machine channels on the multiplexed socket.
      if (state !== "connected") {
        for (const viewer of attachedViewers) {
          if (viewer.machine !== name) continue;
          viewer.closeFromServer();
        }
      }
    },
    /** Change persistent id of a same-address/same-name machine target (SIGO-259): verifies identity changes do not bind the old target to a new core at the same address. */
    setMachineIdentity(
      name: string,
      id: string,
      options?: {
        state?: string;
        since?: number | null;
        why?: string | null;
        terminals?: readonly { address: string; name?: string; cwd?: string }[];
      },
    ) {
      const machine = machineState.find((candidate) => candidate.name === name);
      if (!machine) throw new Error(`Unknown fixture machine: ${name}`);
      machine.id = id;
      if (options?.state !== undefined) machine.state = options.state;
      if (options?.since !== undefined) machine.since = options.since;
      if (options?.why !== undefined) machine.why = options.why;
      if (options?.terminals) {
        machine.terminals = options.terminals.map(machineTerminal);
      }
      for (const viewer of attachedViewers) {
        if (viewer.machine !== name) continue;
        viewer.closeFromServer();
      }
      seq += 1;
      const missedPayload = {
        jsonrpc: "2.0",
        method: "missed",
        params: { seq, terminals: snapshotTerminals() },
      };
      for (const [subscriber, sub] of terminalSubscribers) {
        sendEventNotification(subscriber, sub, missedPayload);
      }
    },
    /** Add a terminal to a fixture machine (simulates remote changes during disconnect, aligned by snapshot after recovery). */
    addMachineTerminal(name: string, terminal: { address: string; name?: string; cwd?: string }) {
      const machine = machineState.find((candidate) => candidate.name === name);
      if (!machine) throw new Error(`Unknown fixture machine: ${name}`);
      machine.terminals.push(machineTerminal(terminal));
    },
    /** Read hex keystrokes received by a specific terminal address (such as `t7`, `alpha/t1`, `beta/t1`). */
    targetProbe(address: string): { keys: string } {
      return { keys: Buffer.from(targetKeys.get(address) ?? "").toString("hex") };
    },
    /** Push new screen output only to viewers attached to the specified terminal address. */
    writeTargetOutput(address: string, value: string): number {
      let sent = 0;
      for (const viewer of observeViewers) {
        if (viewer.address !== address || viewer.socket.destroyed) continue;
        viewer.socket.write(fixtureFrame(viewer.channel, 0, Buffer.from(value)));
        sent += 1;
      }
      return sent;
    },
    /** Change a terminal's cols/rows: local terminals emit core RESIZE notifications, machine terminals only update facts (observers poll on their own). */
    resizeTerminal(address: string, cols: number, rows: number) {
      const located = locate(address);
      const terminal = (located?.machine ? located.machine.terminals : terminals).find(
        ({ address: candidate }) => candidate === (located?.local ?? address),
      );
      if (!terminal) throw new Error(`Unknown fixture terminal: ${address}`);
      terminal.cols = cols;
      terminal.rows = rows;
      if (!located?.machine) resizeViewers(address, { cols, rows });
    },
    /** Terminal addresses on a fixture machine (without machine prefix). */
    machineAddresses(name: string): string[] {
      return (
        machineState
          .find((candidate) => candidate.name === name)
          ?.terminals.map(({ address }) => address) ?? []
      );
    },
    /** Edit shared layout directly on the target machine (bypassing local core) to simulate remote writes by another client while disconnected. */
    writeMachineDocument(name: string, value: unknown): number {
      const machine = machineState.find((candidate) => candidate.name === name);
      if (!machine) throw new Error(`Unknown fixture machine: ${name}`);
      const version = (machine.document?.version ?? 0) + 1;
      machine.document = { version, value };
      return version;
    },
    /** PTY dimensions and keystrokes recorded by the fixture, matching real probe shape (no probe process, `pid` is undefined). */
    probe: async (): Promise<ProbeReading> => ({
      pid: undefined,
      grid: [size.cols, size.rows],
      keys: Buffer.from(keys).toString("hex"),
    }),
    async stop() {
      for (const socket of sockets) socket.destroy();
      const closed = once(fixture, "close");
      fixture.close();
      await closed;
    },
  };
}

/**
 * Stop an isolated real core and wait until its process is gone. `hc server stop` replies before the core has finished exiting,
 * so removing its state directory right after can race the core's last writes (ENOTEMPTY from rmSync). The pid is read
 * before stopping because `hc server status` on a stopped core would start a new one.
 */
export async function stopCoreAndWait(exec: (...args: string[]) => string) {
  const { pid } = JSON.parse(exec("server", "status", "--json")) as { pid?: number };
  exec("server", "stop");
  if (pid !== undefined) await waitForProcessesExit([pid], "core");
}

/**
 * Wait until every listed process is gone (shared by core and desktop teardown, SIGO-381). Stop requests and
 * close() calls can return before a process finishes exiting; removing its state directory right after races its last
 * SQLite writes (ENOTEMPTY from rmSync, `disk I/O error` in the process).
 */
export async function waitForProcessesExit(pids: readonly number[], label: string) {
  await expect
    .poll(() => pids.filter(processAlive), {
      message: `${label} PIDs still running after stop`,
      timeout: 15_000,
    })
    .toEqual([]);
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Run cleanup steps sequentially (equivalent to nested try/finally): if an earlier step throws, later steps still run so cores or directories don't leak;
 * throws the first error after all steps complete.
 */
export async function cleanUp(...steps: (() => unknown)[]) {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw errors[0];
}

/**
 * Default destination for acceptance screenshots: `.scratch/ticket/<ticket>/` in the main checkout (gitignored), avoiding temp roots deleted by `finally`.
 * `SIGO_EVIDENCE_DIR` overrides this verbatim. When running in a worktree, resolves back to the main checkout via `git rev-parse --git-common-dir`
 * so evidence does not disappear when the worktree is removed.
 */
export function evidenceDir(ticket: string): string {
  if (process.env.SIGO_EVIDENCE_DIR) {
    mkdirSync(process.env.SIGO_EVIDENCE_DIR, { recursive: true });
    return process.env.SIGO_EVIDENCE_DIR;
  }
  let root = process.cwd();
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (common) root = dirname(resolve(root, common));
  } catch {
    // Not inside a git checkout (e.g. an unpacked evaluation environment): fall back to current directory.
  }
  const directory = join(root, ".scratch", "ticket", ticket);
  mkdirSync(directory, { recursive: true });
  return directory;
}

/**
 * Assert that the document version stays at `expected` for at least one poll cycle (default 6s, covering the 5s layout poll).
 * Fails immediately with the changed value if modified within the window, instead of sleeping a fixed duration then checking once.
 */
export async function expectStableVersion(
  readVersion: () => Promise<number>,
  expected: number,
  { windowMs = 6_000, timeoutMs = 20_000 } = {},
) {
  const started = Date.now();
  await expect
    .poll(
      async () => {
        const version = await readVersion();
        if (version !== expected)
          throw new Error(`文档版本在 ${windowMs}ms 内从 ${expected} 变成 ${version}。`);
        return Date.now() - started >= windowMs;
      },
      { timeout: timeoutMs, intervals: [500] },
    )
    .toBe(true);
}

export async function readProbe(path: string) {
  const socket = createConnection(path).setEncoding("utf8");
  let json = "";
  for await (const chunk of socket) json += chunk;
  return JSON.parse(json) as {
    pid: number;
    grid: [number, number];
    keys: string;
    tick?: number;
    firstKeyAt?: number;
    resizeRedraws?: number;
    /** `colsxrows` grids recorded in order whenever SIGWINCH arrives. */
    winchGrids?: string[];
  };
}

/** Send one JSON-RPC request to core (e.g. `terminal.kill`) and return the raw reply (including `result` or `error`). */
export async function coreRpc(socketPath: string, method: string, params: object = {}) {
  const socket = createConnection(socketPath).setEncoding("utf8");
  try {
    socket.write(
      [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { generation: 1 } }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
        "",
      ].join("\n"),
    );
    let pending = "";
    for await (const chunk of socket) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const reply = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown };
        if (reply.id === 2) return reply;
      }
    }
    throw new Error("Core did not reply.");
  } finally {
    socket.destroy();
  }
}

/**
 * For Playwright locators: select only elements exposed in front. The workbench mounts layers per computer/core (ADR-0028);
 * hidden layers only clip with clip-path and still lay out, so `:visible` still considers them visible; background Spaces and Tabs inside layers are `hidden`.
 * Appending this excludes both.
 */
export const SHOWN = ":not([data-layer-hidden] *):visible";

export async function captureScreen(page: Page) {
  await page.addInitScript(() => {
    // Record every glyph drawn to canvas by coordinates; when the renderer clears a line (full-row background fillRect),
    // clears the screen (full-canvas fillRect), or calls clearRect, remove glyphs inside that rectangle too,
    // otherwise stale cells remain and "keep last frame" assertions would false-pass.
    // Index cells by y row: during full-screen redraw, the renderer calls fillRect once per cell, so scanning all cells per rect is O(N^2)
    // and redrawing a 200x120 screen would freeze the page for seconds.
    type Cell = [number, number, string];
    type Painted = { cells: Map<string, Cell>; rows: Map<number, Set<string>> };
    const paints = new WeakMap<HTMLCanvasElement, Painted>();
    const queued = new WeakSet<HTMLCanvasElement>();
    const publish = (canvas: HTMLCanvasElement, { cells }: Painted) => {
      if (queued.has(canvas)) return;
      queued.add(canvas);
      queueMicrotask(() => {
        queued.delete(canvas);
        canvas.dataset.painted = JSON.stringify(
          [...cells.entries()].map(([key, [, , text]]) => [key, text]),
        );
      });
    };
    const paintedOf = (canvas: HTMLCanvasElement) => {
      let painted = paints.get(canvas);
      if (!painted) {
        painted = { cells: new Map(), rows: new Map() };
        paints.set(canvas, painted);
      }
      return painted;
    };
    const erase = (canvas: HTMLCanvasElement, x: number, y: number, w: number, h: number) => {
      const painted = paints.get(canvas);
      if (!painted?.cells.size) return;
      const [left, right] = w < 0 ? [x + w, x] : [x, x + w];
      const [top, bottom] = h < 0 ? [y + h, y] : [y, y + h];
      let erased = false;
      for (const [cy, keys] of painted.rows) {
        if (cy < top || cy > bottom) continue;
        for (const key of keys) {
          const cell = painted.cells.get(key);
          if (cell && cell[0] >= left && cell[0] < right) {
            painted.cells.delete(key);
            keys.delete(key);
            erased = true;
          }
        }
        if (!keys.size) painted.rows.delete(cy);
      }
      if (erased) publish(canvas, painted);
    };
    const prototype = CanvasRenderingContext2D.prototype;
    const { fillText, fillRect, clearRect } = prototype;
    prototype.fillText = function (text, x, y, maxWidth) {
      if (maxWidth === undefined) fillText.call(this, text, x, y);
      else fillText.call(this, text, x, y, maxWidth);
      const painted = paintedOf(this.canvas);
      const key = `${y},${x}`;
      painted.cells.set(key, [x, y, text]);
      let row = painted.rows.get(y);
      if (!row) {
        row = new Set();
        painted.rows.set(y, row);
      }
      row.add(key);
      publish(this.canvas, painted);
    };
    prototype.fillRect = function (x, y, w, h) {
      fillRect.call(this, x, y, w, h);
      erase(this.canvas, x, y, w, h);
    };
    prototype.clearRect = function (x, y, w, h) {
      clearRect.call(this, x, y, w, h);
      erase(this.canvas, x, y, w, h);
    };
  });
  // Under single-canvas (ADR-0028), the page has a stage canvas and per-pane placeholder canvases: default to reading the single exposed pane placeholder canvas.
  const MISSING_HOOKS =
    "Missing window.sigoTerminalScreen on a canvas stage: rebuild with `pnpm build:test` before running Playwright.";
  return (canvas = page.locator(`.terminal-viewport canvas${SHOWN}`)) =>
    canvas
      .evaluate(
        async (canvas, missingHooks) => {
          // Rust renderer (desktop default since SIGO-187) draws inside a Worker so fillText cannot be intercepted: read viewport text from its debug hook instead (`pnpm build:test`).
          const host: unknown = Reflect.get(window, "sigoTerminalScreen");
          const screenText =
            host && typeof host === "object" ? Reflect.get(host, "screenText") : undefined;
          if (canvas.dataset.painted === undefined) {
            if (typeof screenText === "function") {
              const text: unknown = await screenText(canvas);
              if (typeof text === "string") return text;
            } else if (canvas.closest("[data-canvas-stage]")) {
              throw new Error(missingHooks);
            }
          }
          const cells: [string, string][] = JSON.parse(canvas.dataset.painted ?? "[]");
          return cells
            .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
            .map(([, text]) => text)
            .join("");
        },
        MISSING_HOOKS,
        { timeout: 1000 },
      )
      .catch((error: unknown) => {
        if (error instanceof Error && error.message.includes(MISSING_HOOKS)) throw error;
        return "";
      });
}

/** Read and write the shared layout document (herdr-app) directly in core to seed or verify layouts. */
export async function layoutRpc(
  socketPath: string,
  method: "doc.get" | "doc.set",
  params: object = {},
) {
  const socket = createConnection(socketPath).setEncoding("utf8");
  try {
    socket.write(
      [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "hello",
          params: { generation: 1 },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method,
          params: { name: "herdr-app", ...params },
        }),
        "",
      ].join("\n"),
    );
    let pending = "";
    for await (const chunk of socket) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const reply = JSON.parse(line);
        if (reply.id === 2) return reply;
      }
    }
    throw new Error("Core did not reply.");
  } finally {
    socket.destroy();
  }
}

/** Put startCore's main probe into the shared layout to run acceptance through the full pane entry point. */
export async function seedSinglePaneSpace(socketPath: string, address = "t7") {
  const reply = await layoutRpc(socketPath, "doc.set", {
    version: 0,
    value: {
      spaces: [
        {
          id: "probe-space",
          name: "探针 Space",
          folder: "",
          tabs: [
            {
              id: "probe-tab",
              name: "探针标签",
              root: { id: "probe-pane", type: "block", content: { terminal: address } },
            },
          ],
        },
      ],
    },
  });
  expect(reply.result).toEqual({ version: 1 });
}
