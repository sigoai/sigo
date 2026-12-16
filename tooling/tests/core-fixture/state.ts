// Mutable protocol-fixture state and projections shared by the fixture server.
import type { Socket } from "node:net";

import {
  PROBE_MODES,
  type FixtureMachine,
  type FixtureMachineOption,
  type FixtureTerminal,
  type FixtureViewer,
  type StartCoreOptions,
} from "./types.ts";

export interface EventSub {
  framed: boolean;
  channel: number | null;
}

export interface AgentFact {
  reported: true;
  status: { state: string; app?: string; kind?: string; msg?: string; title?: string } | null;
  created_ms: number;
  status_ms: number | null;
  turn: number;
}

export interface FixtureSize {
  cols: number;
  rows: number;
}

export interface FixtureState {
  readonly root: string;
  readonly name: string;
  readonly prefix: string;
  readonly suffix: string;
  keys: string;
  readonly targetKeys: Map<string, string>;
  document: { version: number; value: unknown };
  readonly docSubscribers: Map<Socket, EventSub & { docs: readonly string[] }>;
  seq: number;
  readonly extra: FixtureTerminal[];
  readonly probeTerminal: FixtureTerminal;
  readonly terminals: FixtureTerminal[];
  readonly agentFacts: Map<string, AgentFact>;
  readonly runs: FixtureTerminal[];
  nextAddress: number;
  readonly machineState: FixtureMachine[];
  nextMachineAddress: number;
  failures: number;
  lostReceipts: number;
  size: FixtureSize;
  readonly attachedViewers: Set<FixtureViewer>;
  readonly grids: Map<string, FixtureSize>;
  readonly sockets: Set<Socket>;
  readonly terminalSubscribers: Map<Socket, EventSub>;
  readonly delayActiveAttach: StartCoreOptions["delayActiveAttach"];
}

export function fixtureFrame(channel: number, kind: number, data: Buffer) {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(channel);
  header[4] = kind;
  header.writeUInt32LE(data.length, 5);
  return Buffer.concat([header, data]);
}

export function machineTerminal(terminal: {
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

function buildMachines(machines: readonly FixtureMachineOption[]): FixtureMachine[] {
  return machines.map((machine, index) => ({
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
}

export function createFixtureState(
  root: string,
  name: string,
  options: StartCoreOptions = {},
): FixtureState {
  const [prefix, suffix] = options.mode ? PROBE_MODES[options.mode] : ["", ""];
  const extra = (options.extraTerminals ?? []).map((terminal, index): FixtureTerminal => {
    const value: FixtureTerminal = {
      address: `t${index + 8}`,
      name: typeof terminal === "string" ? terminal : terminal.name,
      state: "live",
    };
    if (typeof terminal !== "string" && terminal.cwd) value.cwd = terminal.cwd;
    // argv is fixture-only: terminal.list includes it so Host daemon identifies the program (tab title).
    if (typeof terminal !== "string" && terminal.argv) value.argv = terminal.argv;
    return value;
  });
  const probeTerminal: FixtureTerminal = {
    address: "t7",
    name,
    state: "live",
    ...(options.probeCwd && { cwd: options.probeCwd }),
  };
  const terminals: FixtureTerminal[] = [probeTerminal, ...extra];
  const agentFacts = new Map<string, AgentFact>();
  if (options.agent) {
    agentFacts.set("t7", {
      reported: true,
      status: { state: options.agent.state, app: "fixture", title: name },
      created_ms: options.agent.createdMs,
      status_ms: options.agent.statusMs,
      turn: options.agent.turn,
    });
  }
  return {
    root,
    name,
    prefix,
    suffix,
    keys: "",
    targetKeys: new Map(),
    document: { version: 0, value: null },
    docSubscribers: new Map(),
    seq: 0,
    extra,
    probeTerminal,
    terminals,
    agentFacts,
    // Monotonically increasing addresses: never reuse old addresses after rm, so a new terminal cannot replace a reclaimed one and mask reclamation assertions.
    runs: [],
    nextAddress: 8 + extra.length,
    machineState: buildMachines(options.machines ?? []),
    nextMachineAddress: 2,
    failures: options.failRuns ?? 0,
    lostReceipts: options.loseRunReceipts ?? 0,
    size: { cols: 80, rows: 24 },
    attachedViewers: new Set(),
    grids: new Map(),
    sockets: new Set(),
    terminalSubscribers: new Map(),
    delayActiveAttach: options.delayActiveAttach,
  };
}

export function docMatches(name: string, pattern: string) {
  return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

export function terminalAgentFacts(state: FixtureState, terminal: FixtureTerminal) {
  const facts = state.agentFacts.get(terminal.address);
  return {
    ...(terminal === state.probeTerminal || facts
      ? {
          foreground: {
            cwd: terminal.cwd ?? state.root,
            pid: 1,
            name: terminal.name ?? "sh",
            argv: terminal.argv ?? [],
          },
        }
      : {}),
    ...facts,
  };
}

/** Split `machine/t7`: no prefix means a local terminal. */
export function locate(state: FixtureState, address: unknown) {
  if (typeof address !== "string") return undefined;
  const slash = address.indexOf("/");
  if (slash < 0) {
    return { machine: undefined, local: address, address };
  }
  const machine = state.machineState.find(({ name: label }) => label === address.slice(0, slash));
  if (!machine) return undefined;
  return { machine, local: address.slice(slash + 1), address };
}

export function paintViewer(state: FixtureState, viewer: FixtureViewer) {
  if (viewer.socket.destroyed) return;
  viewer.socket.write(
    fixtureFrame(
      viewer.channel,
      0,
      Buffer.from(
        state.prefix +
          "\x1b[2J\x1b[HKEYS[" +
          Buffer.from(state.keys).toString("hex") +
          "]" +
          state.suffix,
      ),
    ),
  );
}

/**
 * Resize one terminal's PTY: only that terminal's viewers get the RESIZE notification, and the probe redraws only when the grid
 * actually changed (a same-size TIOCSWINSZ raises no SIGWINCH). Repainting every viewer on any resize let one page's late
 * takeover or pane resize clear output another terminal had just been sent, which slow software-rendered runners hit (SIGO-357).
 */
export function resizeViewers(state: FixtureState, address: string, grid: FixtureSize) {
  const previous = state.grids.get(address) ?? state.size;
  const changed = previous.cols !== grid.cols || previous.rows !== grid.rows;
  state.grids.set(address, grid);
  state.size = grid;
  const payload = Buffer.alloc(4);
  payload.writeUInt16LE(grid.cols);
  payload.writeUInt16LE(grid.rows, 2);
  for (const viewer of state.attachedViewers) {
    if (viewer.address !== address || viewer.machine || viewer.socket.destroyed) continue;
    if (viewer.observe) viewer.socket.write(fixtureFrame(viewer.channel, 3, payload));
    if (changed) paintViewer(state, viewer);
  }
}

export function sendEventNotification(socket: Socket, sub: EventSub, payload: object) {
  if (socket.destroyed) return;
  const json = JSON.stringify(payload);
  // Matches real hc: dedicated event channels are line-delimited JSON byte streams ending with a newline; control channel 0 stays one message per frame.
  const channel = sub.channel ?? 0;
  socket.write(
    sub.framed ? fixtureFrame(channel, 0, Buffer.from(channel ? `${json}\n` : json)) : `${json}\n`,
  );
}

export function snapshotTerminals(state: FixtureState) {
  return [
    ...state.terminals.map((terminal) => {
      const facts = state.agentFacts.get(terminal.address);
      return {
        ...terminal,
        argv: terminal.argv ?? [],
        cwd: terminal.cwd ?? "",
        cols: terminal.cols ?? state.size.cols,
        rows: terminal.rows ?? state.size.rows,
        created_ms: facts?.created_ms ?? 0,
        screen: "exact",
        ...terminalAgentFacts(state, terminal),
        ...(terminal.state === "finished" && {
          exit_code: terminal.exitCode ?? 0,
          ...(terminal.finishedAt != null && { finished_ms: terminal.finishedAt }),
        }),
      };
    }),
    // `hc machine` terminals are also emitted via the local core's subscription with a machine prefix (SIGO-200);
    // omitted when the remote core is disconnected.
    ...state.machineState.flatMap((machine) =>
      machine.state === "connected"
        ? machine.terminals.map((terminal) => ({
            address: `${machine.name}/${terminal.address}`,
            name: terminal.name,
            state: terminal.state,
            argv: terminal.argv ?? [],
            cwd: terminal.cwd ?? "",
            cols: terminal.cols ?? state.size.cols,
            rows: terminal.rows ?? state.size.rows,
            created_ms: 0,
            screen: "exact",
            ...(terminal.cwd && {
              foreground: {
                cwd: terminal.cwd,
                pid: 1,
                name: terminal.name ?? "sh",
                argv: terminal.argv ?? [],
              },
            }),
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

export function broadcastTerminalEvent(
  state: FixtureState,
  type: string,
  terminal: string,
  data: unknown,
) {
  const payload = {
    jsonrpc: "2.0",
    method: "event",
    params: { seq: ++state.seq, type, terminal, data },
  };
  for (const [subscriber, sub] of state.terminalSubscribers) {
    sendEventNotification(subscriber, sub, payload);
  }
}

export function formatMachines(state: FixtureState) {
  return state.machineState.map((machine) => ({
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
