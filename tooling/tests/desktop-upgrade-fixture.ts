import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { cleanUp, startCore, waitForProcessesExit } from "./core-fixture.ts";
import { readInstanceHolder } from "./host-daemon-fixture.ts";
import { writeTestLaunchAgent } from "./launch-agent-fixture.ts";

// A Mac with an older Sigo on it, for the Desktop upgrade gate (ADR-0101 "Evidence required").
// Every computer has a private HOME, so its LaunchAgent label, runtime store, state and herdr-core
// differ from those of the person who runs the gate. The gate drives the app only from outside.

/** Installers that people have. The gate must use these bytes, not a build that looks like them. */
const PUBLISHED = {
  "0.1.25": {
    file: "Sigo-0.1.25-mac-arm64.dmg",
    sha256: "dd7914e565ff12683ba3fbdd3033cb15d8e6fed7a4529eff66290a0cf6a0850a",
  },
  "0.1.30": {
    file: "Sigo-0.1.30-macos-aarch64.dmg",
    sha256: "51be41e7fe90c9174a7d750c09076df1543fad70e1bfcf4ac83210ecd31fec05",
  },
} as const;
export type PublishedVersion = keyof typeof PUBLISHED;

const SERVICE_ORIGIN = "https://api.sigo.sh";
const BUNDLED_RUNTIME = "Contents/Resources/host-daemon/sigo";

/** The gate never skips: a missing input is a gate that did not run. */
function requiredPath(name: string): string {
  const path = process.env[name];
  if (!path || !existsSync(path)) throw new Error(`Set ${name} to an existing path.`);
  return path;
}

const versionOutput = z.object({ version: z.string().min(1), signed: z.boolean() });
const serviceOutput = z.object({
  label: z.string().min(1),
  installed: z.boolean(),
  state: z.string(),
  pid: z.number().int().positive().nullable(),
});

export interface Runtime {
  readonly executable: string;
  readonly version: string;
}

export interface GateRuntimes {
  /** The app under test. Without it the gate runs the updater of `candidate` by itself. */
  readonly app: string | undefined;
  readonly candidate: Runtime;
  /** Built from this tree: older than the candidate, and it already reports its activity. */
  readonly older: Runtime;
  /** Built from this tree: newer than the candidate. */
  readonly newer: Runtime;
  published(version: PublishedVersion): string;
  dispose(): void;
}

export function loadGateRuntimes(): GateRuntimes {
  const directory = mkdtempSync("/tmp/sg-rt-");
  const home = join(directory, "home");
  mkdirSync(home);
  const driver = z.enum(["desktop", "updater"]).parse(process.env.SIGO_GATE_DRIVER);
  const app = driver === "desktop" ? requiredPath("SIGO_GATE_APP") : undefined;
  const executable = app ? join(app, BUNDLED_RUNTIME) : requiredPath("SIGO_GATE_CANDIDATE");
  const describe = (runtime: string) =>
    versionOutput.parse(
      JSON.parse(
        execFileSync(runtime, ["version", "--json"], {
          env: { HOME: home, PATH: process.env.PATH },
          encoding: "utf8",
        }),
      ),
    );
  const built = (name: string) => {
    const runtime = requiredPath(name);
    return { executable: runtime, version: describe(runtime).version };
  };
  const { version, signed } = describe(executable);
  if (app && !signed) throw new Error("The gate needs an app with a signed release runtime.");
  const extracted = new Map<PublishedVersion, string>();
  return {
    app,
    candidate: { executable, version },
    older: built("SIGO_GATE_OLDER_RUNTIME"),
    newer: built("SIGO_GATE_NEWER_RUNTIME"),
    published(wanted) {
      const known = extracted.get(wanted);
      if (known) return known;
      const { file, sha256 } = PUBLISHED[wanted];
      const installer = join(requiredPath("SIGO_GATE_PUBLISHED_DIR"), file);
      const digest = createHash("sha256").update(readFileSync(installer)).digest("hex");
      if (digest !== sha256) throw new Error(`${installer} is not the published installer.`);
      const mount = join(directory, `mount-${wanted}`);
      const runtime = join(directory, `sigo-${wanted}`);
      mkdirSync(mount);
      execFileSync(
        "/usr/bin/hdiutil",
        ["attach", installer, "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount],
        { stdio: "ignore" },
      );
      try {
        execFileSync("/bin/cp", [join(mount, "Sigo.app", BUNDLED_RUNTIME), runtime]);
      } finally {
        execFileSync("/usr/bin/hdiutil", ["detach", mount], { stdio: "ignore" });
      }
      execFileSync("/usr/bin/codesign", ["--verify", "--strict", runtime]);
      extracted.set(wanted, runtime);
      return runtime;
    },
    dispose: () => rmSync(directory, { recursive: true, force: true }),
  };
}

export interface RunningUpgrade {
  /** Ends when the updater ended. The app keeps running, so there this resolves at once. */
  readonly finished: Promise<unknown>;
  /** Whether the upgrade found this newer daemon. A driver that never ran also changes nothing. */
  foundNewerDaemon(daemon: { readonly pid: number; readonly version: string }): boolean;
  /** Quits Desktop, or takes away the process group that started the updater. */
  quit(): Promise<void>;
}

const TICKER = 'i=0; while :; do i=$((i+1)); echo "tick $i"; sleep 0.1; done';

export async function startOlderComputer(runtimes: GateRuntimes) {
  // `sigo` writes canonical paths into the service definition, and `/tmp` is a link.
  const home = realpathSync(mkdtempSync("/tmp/sg-up-"));
  const state = join(home, ".sigo-host");
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    PATH: process.env.PATH,
    USER: process.env.USER,
    TMPDIR: process.env.TMPDIR,
  };
  const sockets = join(home, ".local", "state", "herdr-core", "gate");
  mkdirSync(sockets, { recursive: true, mode: 0o700 });

  const sigo = (executable: string, ...args: string[]) => {
    const result = spawnSync(executable, args, { env, encoding: "utf8", timeout: 60_000 });
    if (result.status !== 0) {
      throw new Error(`sigo ${args.join(" ")} failed: ${result.stdout}${result.stderr}`);
    }
    return result.stdout;
  };
  const service = () =>
    serviceOutput.parse(
      JSON.parse(sigo(runtimes.candidate.executable, "daemon", "status", "--json")),
    );
  const { label } = service();
  if (existsSync(join(homedir(), "Library", "LaunchAgents", `${label}.plist`))) {
    throw new Error(`${label} is the service of this account. The gate must not touch it.`);
  }

  const started: number[] = [];
  const core = await startCore(join(home, "core"), "gate-probe", join(sockets, "gate.sock"));
  const ticker = core.runChild?.(null, "ticker", ["/bin/sh", "-c", TICKER]);
  if (!ticker || !core.monitor) throw new Error("The gate needs a real herdr-core (SIGO_TEST_HC).");
  const probe = await core.probe();
  const tickerPid = core.get(ticker).pid;

  const holder = () => readInstanceHolder(state, { waitForHolder: false });
  const stopPid = async (pid: number) => {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
    await waitForProcessesExit([pid], "older Host daemon");
  };

  return {
    home,
    state,
    service,
    holder,
    env,
    core,
    /** The version that the runtime store selects for the service. */
    selectedRuntime: () => readlinkSync(join(state, "runtime", "current")).replace("versions/", ""),
    /** What `sigo daemon install` of that release leaves behind. */
    installService(executable: string) {
      sigo(executable, "update", "--bootstrap", "--json");
      sigo(executable, "daemon", "install", "--json");
    },
    /**
     * The same for a runtime built from this tree. It has no notarization, so `daemon install`
     * accepts it only with a definition that is already there.
     */
    installBuiltService({ executable, version }: Runtime) {
      const store = join(state, "runtime");
      const release = join(store, "versions", version);
      mkdirSync(release, { recursive: true, mode: 0o700 });
      copyFileSync(executable, join(release, "sigo"));
      symlinkSync(join("versions", version), join(store, "current"));
      writeTestLaunchAgent({ home, stateDirectory: state, label, serviceOrigin: SERVICE_ORIGIN });
      sigo(executable, "daemon", "install", "--json");
    },
    turnOff: (executable: string) => sigo(executable, "daemon", "stop", "--json"),
    /** A daemon outside the service: `desktop` is what an older Desktop started and left. */
    startDaemon(executable: string, host: "cli" | "desktop") {
      const child = spawn(executable, ["daemon", "run"], {
        env: { ...env, SIGO_DAEMON_HOST: host },
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      if (child.pid !== undefined) started.push(child.pid);
    },
    upgrade(): RunningUpgrade {
      if (runtimes.app) return launchApp(runtimes.app, env, started);
      const command = `${JSON.stringify(runtimes.candidate.executable)} update --bootstrap --json | cat`;
      const child = spawn("/bin/sh", ["-c", command], {
        // An unsigned updater changes a service only on request, and never the one of the account.
        env: { ...env, SIGO_BOOTSTRAP_SERVICE: "1" },
        detached: true,
        stdio: ["ignore", "pipe", "inherit"],
      });
      let output = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        process.stdout.write(chunk);
      });
      const finished = new Promise((resolve) => child.once("close", resolve));
      return {
        finished,
        foundNewerDaemon: ({ version }) =>
          output.includes(`"type":"runtime_update","version":"${version}","changed":false`),
        async quit() {
          if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
          await finished;
        },
      };
    },
    /**
     * Breaks the installed copy of the candidate while the updater checks the data with it. The
     * updater accepted the runtime by then, so launchd is the first to find out.
     */
    async breakInstalledCandidate(timeoutMs: number) {
      const installed = join(state, "runtime", "versions", runtimes.candidate.version, "sigo");
      const deadline = Date.now() + timeoutMs;
      while (!isCheckingData(home)) {
        if (Date.now() > deadline) throw new Error("The updater never checked the data.");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const broken = join(home, "broken-sigo");
      writeFileSync(broken, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      renameSync(broken, installed);
    },
    /** Both terminals run in the same processes, and the ticker screen has every line once. */
    async terminals() {
      const screen = await promisify(execFile)(
        requiredPath("SIGO_TEST_HC"),
        ["read", ticker, "--lines", "5000"],
        { env: { ...env, HC_SOCKET: core.socketPath }, maxBuffer: 1 << 24 },
      );
      const ticks = [...screen.stdout.matchAll(/^tick (\d+)\s*$/gm)].map((match) =>
        Number(match[1]),
      );
      return {
        samePids:
          (await core.probe()).pid === probe.pid &&
          tickerPid !== undefined &&
          core.get(ticker).pid === tickerPid,
        complete: ticks.length > 0 && ticks.every((tick, index) => tick === index + 1),
        ticks: ticks.length,
      };
    },
    async dispose() {
      await cleanUp(
        () => {
          if (service().installed) sigo(runtimes.candidate.executable, "daemon", "uninstall");
        },
        async () => {
          const last = await holder();
          if (last) await stopPid(last.pid);
        },
        async () => {
          for (const pid of started) await stopPid(pid);
        },
        () => core.stop(),
        () => rmSync(home, { recursive: true, force: true }),
      );
    },
  };
}

export type OlderComputer = Awaited<ReturnType<typeof startOlderComputer>>;

/** Whether an updater of this computer runs its migration rehearsal. */
function isCheckingData(home: string): boolean {
  const processes = execFileSync("/bin/ps", ["-axwwE", "-o", "command="], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  return processes
    .split("\n")
    .some((line) => line.includes("--internal-rehearse-migrations") && line.includes(home));
}

/** Whether a live process has a Unix socket connection to another one. */
export function isConnectedTo(client: number, server: number): boolean {
  const sockets = (pid: number, field: string) =>
    spawnSync("/usr/sbin/lsof", ["-nP", "-a", "-U", "-p", String(pid), "-F", field], {
      encoding: "utf8",
    })
      .stdout.split("\n")
      .filter((line) => line.startsWith(field))
      .map((line) => line.slice(1));
  // `lsof` names the other end of a connection by the address that its owner shows as the device.
  const ends = new Set(sockets(server, "d").map((device) => `->${device}`));
  return sockets(client, "n").some((name) => ends.has(name));
}

/** Asks one app process to quit, as the Dock does. It needs no Automation permission. */
function quitApp(pid: number) {
  const script = [
    'ObjC.import("AppKit");',
    `$.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate;`,
  ].join("\n");
  execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script]);
}

function launchApp(app: string, env: NodeJS.ProcessEnv, started: number[]): RunningUpgrade {
  const child = spawn(join(app, "Contents", "MacOS", "Sigo"), [], { env, stdio: "ignore" });
  const { pid } = child;
  if (pid === undefined) throw new Error(`Could not start ${app}.`);
  started.push(pid);
  return {
    finished: Promise.resolve(),
    foundNewerDaemon: (daemon) => isConnectedTo(pid, daemon.pid),
    async quit() {
      quitApp(pid);
      await waitForProcessesExit([pid], "Sigo Desktop");
    },
  };
}
