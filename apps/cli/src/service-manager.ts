import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { readStartupHealth } from "@sigo/host-daemon/startup-health";

import { hasDefinition, missing, type DaemonRegistration } from "./daemon-registration.ts";
import { CliFailure } from "./output.ts";

const exec = promisify(execFile);
const commandOptions = {
  env: { ...process.env, LC_ALL: "C" },
  maxBuffer: 1024 * 1024,
  timeout: 20_000,
};

async function command(file: string, args: readonly string[], timeout?: number) {
  try {
    const { stdout } = await exec(file, args, {
      ...commandOptions,
      ...(timeout !== undefined && { timeout, killSignal: "SIGKILL" }),
    });
    return { code: 0, stdout, stderr: "" };
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "number" &&
      "stdout" in error &&
      typeof error.stdout === "string" &&
      "stderr" in error &&
      typeof error.stderr === "string"
    )
      return { code: error.code, stdout: error.stdout, stderr: error.stderr };
    throw new CliFailure(
      "failed",
      "Could not reach the system service manager.",
      "sigo daemon status",
    );
  }
}

const launchctl = (args: readonly string[], timeout?: number) =>
  command("/bin/launchctl", args, timeout);
const systemctl = (args: readonly string[], timeout?: number) =>
  command("/usr/bin/systemctl", ["--user", ...args], timeout);

export async function systemdLinger(uid: number, timeout: number): Promise<boolean | undefined> {
  const result = await command(
    "/usr/bin/loginctl",
    ["show-user", String(uid), "--property=Linger", "--value"],
    timeout,
  );
  const value = result.stdout.trim();
  if (result.code === 0 && (value === "yes" || value === "no")) return value === "yes";
}

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Without a ProcessType, launchd schedules the daemon below ordinary user processes. Terminal input
 * and echo cross the daemon, so a busy Computer would delay typing.
 */
const INTERACTIVE_PROCESS = "<key>ProcessType</key><string>Interactive</string>";

function plist(registration: DaemonRegistration, executable: string): string {
  const { environment, label, logFile } = registration;
  const variables = Object.entries(environment)
    .map(([name, value]) => `<key>${name}</key><string>${xml(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
<key>Label</key><string>${label}</string>
<key>AssociatedBundleIdentifiers</key><array><string>sh.sigo.desktop</string></array>
<key>ProgramArguments</key><array><string>${xml(executable)}</string><string>daemon</string><string>run</string></array>
${INTERACTIVE_PROCESS}
<key>RunAtLoad</key><true/>
<key>ExitTimeOut</key><integer>10</integer>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>EnvironmentVariables</key><dict>
${variables}
</dict>
<key>StandardOutPath</key><string>${xml(logFile)}</string>
<key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict>
</plist>
`;
}

function unitQuote(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;
}

function unit(registration: DaemonRegistration, executable: string): string {
  const variables = Object.entries(registration.environment)
    .map(([name, value]) => `Environment=${unitQuote(`${name}=${value}`)}`)
    .join("\n");
  return `[Unit]
Description=Sigo Host daemon

[Service]
ExecStart=:${unitQuote(executable)} daemon run
${variables}
StandardOutput=append:${registration.logFile.replaceAll("%", "%%")}
StandardError=inherit
TimeoutStopSec=10s
Restart=on-failure
RestartSec=2s
UMask=0077

[Install]
WantedBy=default.target
`;
}

export async function hasVersionedDefinition(registration: DaemonRegistration): Promise<boolean> {
  const contents = await readFile(registration.definition, "utf8");
  const path =
    registration.manager === "launchd"
      ? /^<key>ProgramArguments<\/key><array><string>([^<]+)<\/string><string>daemon<\/string><string>run<\/string><\/array>$/m.exec(
          contents,
        )?.[1]
      : /^ExecStart=:"(.+)" daemon run$/m.exec(contents)?.[1];
  return (
    path !== undefined &&
    /\/\.sigo\/runtime\/versions\/[A-Za-z0-9][A-Za-z0-9.+_-]*\/sigo$/.test(path)
  );
}

export async function writeDefinition(
  registration: DaemonRegistration,
  executable: string,
): Promise<void> {
  const { definition, stateDirectory, manager, logFile } = registration;
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  await mkdir(dirname(definition), { recursive: true, mode: 0o700 });
  await mkdir(dirname(logFile), { recursive: true, mode: 0o700 });
  const log = await open(logFile, "a", 0o600);
  await log.close();
  await replaceDefinition(
    definition,
    manager === "launchd" ? plist(registration, executable) : unit(registration, executable),
  );
}

/**
 * Add the interactive ProcessType to a LaunchAgent installed by an earlier release, keeping the rest
 * of the file. launchd applies it the next time the service is registered, not to a running daemon.
 */
export async function ensureInteractiveDefinition(registration: DaemonRegistration): Promise<void> {
  if (registration.manager !== "launchd") return;
  const contents = await readFile(registration.definition, "utf8");
  if (contents.includes("<key>ProcessType</key>")) return;
  const updated = contents.replace("<key>RunAtLoad</key>", `${INTERACTIVE_PROCESS}\n$&`);
  if (updated !== contents) await replaceDefinition(registration.definition, updated);
}

async function replaceDefinition(definition: string, contents: string): Promise<void> {
  const temporary = `${definition}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { mode: 0o600, flag: "wx" });
    await rename(temporary, definition);
  } finally {
    await rm(temporary, { force: true });
  }
}

export type DaemonState =
  | "not_installed"
  | "stopped"
  | "starting"
  | "running"
  | "stopping"
  | "failed";
export interface DaemonServiceStatus {
  readonly state: DaemonState;
  readonly installed: boolean;
  readonly pid: number | null;
}

interface ServiceManager {
  install(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  reloadDefinition?(): Promise<void>;
  uninstall(): Promise<void>;
  status(timeout?: number): Promise<DaemonServiceStatus>;
}

function managerFailure(action: string): CliFailure {
  return new CliFailure(
    "failed",
    `Could not ${action} the Host daemon service.`,
    "sigo daemon status",
  );
}

async function requireSuccess(
  run: typeof launchctl,
  args: readonly string[],
  action: string,
): Promise<void> {
  if ((await run(args)).code !== 0) throw managerFailure(action);
}

function parsePid(value: string | undefined): number | null {
  const pid = Number(value);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

async function waitForExit(pid: number): Promise<void> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
      throw error;
    }
    await delay(100);
  }
  throw managerFailure("stop");
}

export async function serviceLogs(registration: DaemonRegistration): Promise<string> {
  try {
    const file = await open(registration.logFile, "r");
    await file.close();
  } catch (error) {
    if (!missing(error)) throw error;
    return "";
  }
  const result = await command("/usr/bin/tail", ["-n", "100", registration.logFile]);
  if (result.code !== 0) throw managerFailure("read recent logs for");
  return result.stdout;
}

function launchd(registration: DaemonRegistration): ServiceManager {
  const domain = `gui/${process.getuid?.()}`;
  const target = `${domain}/${registration.label}`;
  const query = async (timeout?: number): Promise<string | undefined> => {
    const result = await launchctl(["print", target], timeout);
    if (result.code === 0) return result.stdout;
    if (result.code === 113 || result.stderr.includes("Could not find service")) {
      if ((await launchctl(["print", domain], timeout)).code === 0) return undefined;
    }
    throw new CliFailure(
      "failed",
      "Could not reach launchd for this user. Sign in to the macOS desktop and try again.",
      "sigo daemon status",
    );
  };
  const start = async () => {
    const loaded = await query();
    await requireSuccess(launchctl, ["enable", target], "enable");
    if (!loaded)
      await requireSuccess(launchctl, ["bootstrap", domain, registration.definition], "register");
    else if (!parsePid(/^\s*pid = (\d+)$/m.exec(loaded)?.[1]))
      await requireSuccess(launchctl, ["kickstart", target], "start");
    // A daemon backing off after failed starts is alive but not serving; retry it now.
    else if (backingOff(registration))
      await requireSuccess(launchctl, ["kickstart", "-k", target], "start");
  };
  const bootout = async () => {
    const loaded = await query();
    if (loaded) {
      const pid = parsePid(/^\s*pid = (\d+)$/m.exec(loaded)?.[1]);
      await requireSuccess(launchctl, ["bootout", target], "stop");
      if (pid) await waitForExit(pid);
    }
  };
  return {
    install: start,
    start,
    async restart() {
      await bootout();
      await start();
    },
    stop: bootout,
    async uninstall() {
      await bootout();
      await rm(registration.definition, { force: true });
    },
    async status(timeout) {
      const installed = await hasDefinition(registration);
      const loaded = await query(timeout);
      const pid = parsePid(/^\s*pid = (\d+)$/m.exec(loaded ?? "")?.[1]);
      const state = pid ? "running" : loaded ? "starting" : installed ? "stopped" : "not_installed";
      return { state, installed, pid };
    },
  };
}

function backingOff({ stateDirectory }: DaemonRegistration): boolean {
  return readStartupHealth(stateDirectory)?.outcome === "failed";
}

function systemd(registration: DaemonRegistration): ServiceManager {
  const name = basename(registration.definition);
  return {
    async install() {
      await requireSuccess(systemctl, ["enable", "--now", registration.definition], "register");
    },
    async reloadDefinition() {
      const result = await systemctl(["show", "--property=NeedDaemonReload", "--value", name]);
      if (result.code === 0 && result.stdout.trim() === "yes")
        await requireSuccess(systemctl, ["daemon-reload"], "reload");
    },
    async start() {
      // A daemon backing off after failed starts is alive but not serving; retry it now.
      const action = backingOff(registration) ? "restart" : "start";
      await requireSuccess(systemctl, [action, name], "start");
    },
    async stop() {
      await requireSuccess(systemctl, ["stop", name], "stop");
    },
    async restart() {
      await requireSuccess(systemctl, ["restart", name], "restart");
    },
    async uninstall() {
      await requireSuccess(systemctl, ["disable", "--now", name], "unregister");
      await rm(registration.definition, { force: true });
      await requireSuccess(systemctl, ["daemon-reload"], "reload");
    },
    async status(timeout) {
      const installed = await hasDefinition(registration);
      const result = await systemctl(
        ["show", "--property=LoadState,ActiveState,MainPID", name],
        timeout,
      );
      if (result.stdout.includes("LoadState=not-found\n"))
        return { state: installed ? "stopped" : "not_installed", installed, pid: null };
      if (result.code !== 0)
        throw new CliFailure(
          "failed",
          "Could not reach systemd for this user. Sign in to a session with a systemd user manager.",
          "systemctl --user status",
        );
      const active = /^ActiveState=(.+)$/m.exec(result.stdout)?.[1];
      const states: Readonly<Record<string, DaemonState>> = {
        active: "running",
        activating: "starting",
        deactivating: "stopping",
        failed: "failed",
        reloading: "running",
      };
      const pid = parsePid(/^MainPID=(\d+)$/m.exec(result.stdout)?.[1]);
      return { state: (active && states[active]) || "stopped", installed, pid };
    },
  };
}

export function serviceManager(registration: DaemonRegistration): ServiceManager {
  return registration.manager === "launchd" ? launchd(registration) : systemd(registration);
}
