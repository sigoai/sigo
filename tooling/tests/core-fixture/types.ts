// Wire-level types shared by the real-core and protocol-fixture branches of `core-fixture.ts`.
export type ProbeMode =
  | "fullscreen"
  | "link"
  | "blocked"
  | "keyboard-events"
  | "bracketed-paste"
  | "grid"
  | "history-keys"
  | "search-history";

// Matches probe.py MODES: fixture modes emit the same byte sequences.
export const PROBE_MODES: Record<ProbeMode, readonly [string, string]> = {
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

export interface FixtureMachineTerminalOption {
  address: string;
  name?: string;
  cwd?: string;
  title?: string;
  cols?: number;
  rows?: number;
}

/** An `hc machine` target in the fixture: persistent id, local core's name for it, connection state, and default terminals. */
export interface FixtureMachineOption {
  name: string;
  id?: string;
  state?: string;
  since?: number | null;
  why?: string | null;
  terminals?: readonly FixtureMachineTerminalOption[];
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

/** Options shared by both `startCore` branches. */
export interface StartCoreOptions {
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
}

export interface FixtureTerminal {
  address: string;
  name: string | null;
  state: "live" | "finished";
  argv?: string[];
  cwd?: string | null;
  labels?: Record<string, string>;
  pid?: number | null;
  title?: string;
  cols?: number;
  rows?: number;
  exitCode?: number | null;
  finishedAt?: number | null;
}

export interface FixtureMachine {
  name: string;
  id: string;
  state: string;
  since: number | null;
  why: string | null;
  terminals: FixtureTerminal[];
  exec: FixtureMachineOption["exec"];
  readFile: FixtureMachineOption["readFile"];
  document?: { version: number; value: unknown } | undefined;
}

export interface FixtureViewer {
  readonly socket: import("node:net").Socket;
  readonly channel: number;
  readonly address: string;
  readonly observe: boolean;
  readonly machine: string | undefined;
  readonly closeFromServer: () => void;
}
