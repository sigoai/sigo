// Real isolated herdr-core branch of `startCore`: starts hc under temporary HOME/XDG and probes a real PTY.
import { execFile, execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect } from "@playwright/test";
import { z } from "zod";

import { readProbe, stopCoreAndWait } from "./helpers.ts";
import type { ProbeReading, StartCoreOptions } from "./types.ts";

const probe = fileURLToPath(
  new URL("../../../docs/prototypes/dual-viewer/probe.py", import.meta.url),
);
const flood = fileURLToPath(new URL("../flood.py", import.meta.url));
const directViewer = fileURLToPath(new URL("../direct-viewer.py", import.meta.url));

/** Links an isolated front core to another isolated core through a real Machine transport. */
export async function linkCoreMachine(
  hc: string,
  front: { home: string; socket: string },
  machine: { home: string; socket: string },
  via: string,
): Promise<void> {
  const isolated = (home: string, socket: string) => ({
    HOME: home,
    HC_SESSION: basename(home),
    XDG_RUNTIME_DIR: home,
    XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
    HC_SOCKET: socket,
  });
  writeFileSync(
    via,
    [
      "#!/bin/sh",
      ...Object.entries(isolated(machine.home, machine.socket)).map(
        ([key, value]) => `export ${key}="${value}"`,
      ),
      'exec /bin/sh -c "$1"',
      "",
    ].join("\n"),
  );
  chmodSync(via, 0o700);
  await promisify(execFile)(hc, ["machine", "add", "--via", via, "--name", "box", "--json"], {
    env: { ...process.env, ...isolated(front.home, front.socket) },
    timeout: 15_000,
  });
}

/** `hc run --bg` CLI JSON boundary: herdr-core outputs `{ address }`. */
export const hcRunReceiptSchema = z.object({ address: z.string().min(1) });

function parseLaunchedTerminal(json: string) {
  return hcRunReceiptSchema.parse(JSON.parse(json));
}

export async function startRealCore(
  hc: string,
  root: string,
  name: string,
  socketPath: string,
  options: StartCoreOptions = {},
) {
  const sceneModes = {
    continuous: "scene-live",
    "one-shot": "scene-once",
    "resize-redraw": "scene-resize",
  };
  const sceneMode =
    typeof options.sceneMarkers === "string" ? sceneModes[options.sceneMarkers] : "scene";
  mkdirSync(root, { mode: 0o700 });
  const monitor = join(root, "probe.sock");
  const env = {
    PATH: process.env.PATH,
    ...(options.loginShell && { SHELL: options.loginShell }),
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
    execFileSync(hc, args, {
      env,
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
    });

  const recoveryMonitor = options.keepRecoveryProbe ? join(root, "r.sock") : undefined;
  if (recoveryMonitor) {
    const config = join(root, "herdr-core");
    mkdirSync(config, { recursive: true });
    writeFileSync(
      join(config, "config.toml"),
      `shell = ${JSON.stringify(["python3", probe, recoveryMonitor, ...(options.mode ? [options.mode] : [])])}\n`,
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
        ...(options.probeCwd ? ["--cwd", options.probeCwd] : []),
        "--name",
        name,
        "python3",
        probe,
        monitor,
        ...(options.sceneMarkers
          ? [sceneMode, "0"]
          : options.mode || options.probeReportsAgent
            ? [options.mode ?? ""]
            : []),
        ...(options.probeReportsAgent ? ["--report-agent"] : []),
      ),
    );
    expect(address).toBe("t7");
    const extraAddresses = (options.extraTerminals ?? []).map((extra, index) => {
      const label = typeof extra === "string" ? extra : extra.name;
      const cwd = typeof extra === "string" ? undefined : extra.cwd;
      const child = typeof extra === "string" ? undefined : extra.childProbe;
      const { address: extraAddress } = parseLaunchedTerminal(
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
            : options.sceneMarkers
              ? [sceneMode, String(index + 1)]
              : []),
        ),
      );
      return extraAddress;
    });
    const floodAddresses = (options.floods ?? []).map(({ name: label, history, rate }) => {
      const { address: floodAddress } = parseLaunchedTerminal(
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
      return floodAddress;
    });
    const waitForProbe = async (file: string) => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await readProbe(file);
          return;
        } catch (error) {
          if (attempt >= 100) throw error;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
    };
    await waitForProbe(monitor);
    for (let index = 0; index < (options.extraTerminals ?? []).length; index += 1)
      await waitForProbe(join(root, `p${index}.sock`));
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
      probeExtra: (index: number): Promise<ProbeReading> => readProbe(join(root, `p${index}.sock`)),
      runChild: (parent: string | null, name: string, argv: readonly string[], cwd?: string) => {
        const { address: childAddress } = parseLaunchedTerminal(
          run(
            "run",
            "--bg",
            ...(parent === null ? ["--no-parent"] : ["--parent", parent]),
            "--no-notify",
            ...(cwd === undefined ? [] : ["--cwd", cwd]),
            "--name",
            name,
            ...argv,
          ),
        );
        return childAddress;
      },
      monitor,
      recoveryMonitor,
      writeOutput: undefined,
      runs: undefined,
      update: (value: string, address = "t7") => run("keys", address, value),
      /** Read t7 probe: pid, PTY dimensions, and received keystrokes. */
      probe: (): Promise<ProbeReading> => readProbe(monitor),
      /** `hc get --json`: terminal state, labels, etc. in core. */
      get: (address: string) =>
        JSON.parse(run("get", address, "--json")) as {
          state: string;
          labels?: Record<string, string>;
          pid?: number | null;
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

export type RealCore = Awaited<ReturnType<typeof startRealCore>>;
