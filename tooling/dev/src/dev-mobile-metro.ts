import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

import { devHome } from "./dev-core.ts";
import {
  DEFAULT_METRO_PORT,
  installedAppRecordSchema,
  metroInstanceRecordSchema,
  shouldClearMetroCache,
  type InstalledAppRecord,
  type MetroInstanceRecord,
  type ResolvedMobileServiceEnv,
} from "./dev-mobile-config.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// Metro lifecycle, LAN host discovery, and persisted mobile dev state under `~/.sigo-dev/mobile/`.

const METRO_READY_TIMEOUT_MS = 120_000;
const METRO_POLL_INTERVAL_MS = 500;
const MAX_PORT_SCAN = 20;

export function mobileStateDir(): string {
  const dir = join(devHome().root, "mobile");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function sanitizeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function installRecordPath(checkoutRoot: string, deviceId: string): string {
  const checkoutKey = sanitizeKey(checkoutRoot.split("/").slice(-2).join("_") || "repo");
  return join(mobileStateDir(), `install-${checkoutKey}-${sanitizeKey(deviceId)}.json`);
}

function metroRecordPath(port: number): string {
  return join(mobileStateDir(), `metro-${port}.json`);
}

export function readInstallRecord(
  checkoutRoot: string,
  deviceId: string,
): InstalledAppRecord | undefined {
  const path = installRecordPath(checkoutRoot, deviceId);
  if (!existsSync(path)) return undefined;
  try {
    const parsed = installedAppRecordSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Corrupt or unreadable state file: treat as absent so the next run rebuilds safely.
    return undefined;
  }
}

export function writeInstallRecord(
  checkoutRoot: string,
  deviceId: string,
  record: InstalledAppRecord,
): void {
  writeFileSync(installRecordPath(checkoutRoot, deviceId), `${JSON.stringify(record, null, 2)}\n`);
}

export function readMetroRecord(port: number): MetroInstanceRecord | undefined {
  const path = metroRecordPath(port);
  if (!existsSync(path)) return undefined;
  try {
    const parsed = metroInstanceRecordSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Ignore corrupt state record.
    return undefined;
  }
}

function writeMetroRecord(record: MetroInstanceRecord): void {
  writeFileSync(metroRecordPath(record.port), `${JSON.stringify(record, null, 2)}\n`);
}

function removeMetroRecord(port: number): void {
  rmSync(metroRecordPath(port), { force: true });
}

/** Pick a non-loopback IPv4 LAN address for physical devices, preferring en0. */
export function resolveLanIpv4(): string {
  const interfaces = networkInterfaces();
  const preferredOrder = [
    ...Object.keys(interfaces).filter((name) => name === "en0"),
    ...Object.keys(interfaces).filter((name) => name !== "en0"),
  ];
  for (const name of preferredOrder) {
    const entries = interfaces[name] ?? [];
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  throw new Error(
    "Unable to find a non-loopback LAN IPv4 address for the physical phone to reach Metro.",
  );
}

/** Check whether Metro responds with `packager-status:running` on the given host and port. */
export async function isMetroReady(host: string, port: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  try {
    const response = await fetch(`http://${host}:${port}/status`, { signal: controller.signal });
    if (!response.ok) return false;
    return (await response.text()).includes("packager-status:running");
  } catch {
    // Connection refused or timeout simply means Metro is not ready yet.
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function listeningPid(port: number): number | undefined {
  try {
    const out = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (!first) return undefined;
    const pid = Number(first);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    // Non-zero exit from lsof means no listener on this port.
    return undefined;
  }
}

function processCwd(pid: number): string | undefined {
  try {
    const out = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const line = out.split(/\r?\n/).find((entry) => entry.startsWith("n/"));
    return line ? line.slice(1) : undefined;
  } catch {
    // Process may have exited or lack permission to inspect cwd.
    return undefined;
  }
}

async function stopPid(pid: number): Promise<void> {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Process already exited.
    return;
  }
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      // Process no longer exists.
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Process exited just before SIGKILL.
  }
}

export interface MetroSession {
  readonly port: number;
  readonly host: string;
  readonly hostMode: "lan" | "localhost";
  readonly reused: boolean;
  readonly logPath?: string;
  readonly pid?: number;
  stop(): Promise<void>;
}

function selectPort(options: {
  requestedPort?: number;
  mobileDir: string;
  hostMode: "lan" | "localhost";
  serviceOrigin?: string;
  clear: boolean;
}): { port: number; existingPid?: number; ownedByCheckout: boolean; matchesConfig: boolean } {
  const start = options.requestedPort ?? DEFAULT_METRO_PORT;
  const maxAttempts = options.requestedPort !== undefined ? 1 : MAX_PORT_SCAN;
  for (let offset = 0; offset < maxAttempts; offset++) {
    const port = start + offset;
    const pid = listeningPid(port);
    if (pid === undefined) {
      return { port, ownedByCheckout: false, matchesConfig: false };
    }
    const record = readMetroRecord(port);
    const cwd = processCwd(pid);
    const ownedByCheckout = cwd === options.mobileDir || record?.mobileDir === options.mobileDir;
    if (!ownedByCheckout) continue;
    const matchesConfig =
      !options.clear &&
      record !== undefined &&
      record.hostMode === options.hostMode &&
      (record.serviceOrigin ?? "") === (options.serviceOrigin ?? "");
    return { port, existingPid: pid, ownedByCheckout: true, matchesConfig };
  }
  throw new Error(
    `Port ${start} is in use by another process outside ${options.mobileDir}. Pass --port <free-port>.`,
  );
}

async function waitForMetroReady(
  host: string,
  port: number,
  child: ChildProcess,
  logPath?: string,
): Promise<void> {
  const deadline = Date.now() + METRO_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const hint = logPath ? ` Check ${logPath}.` : "";
      throw new Error(`Metro exited early with code ${child.exitCode}.${hint}`);
    }
    if (await isMetroReady(host, port)) return;
    await new Promise((resolve) => setTimeout(resolve, METRO_POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for Metro on http://${host}:${port}/status.`);
}

export async function ensureMetroRunning(options: {
  mobileDir: string;
  hostMode: "lan" | "localhost";
  serviceEnv: ResolvedMobileServiceEnv;
  requestedPort?: number;
  clear: boolean;
  detach: boolean;
  startIfMissing: boolean;
  baseEnv: NodeJS.ProcessEnv;
}): Promise<MetroSession> {
  const host = options.hostMode === "lan" ? resolveLanIpv4() : "localhost";
  const choice = selectPort({
    ...(options.requestedPort !== undefined && { requestedPort: options.requestedPort }),
    mobileDir: options.mobileDir,
    hostMode: options.hostMode,
    ...(options.serviceEnv.serviceOrigin !== undefined && {
      serviceOrigin: options.serviceEnv.serviceOrigin,
    }),
    clear: options.clear,
  });

  if (!options.startIfMissing) {
    if (await isMetroReady(host, choice.port)) {
      return {
        port: choice.port,
        host,
        hostMode: options.hostMode,
        reused: true,
        ...(choice.existingPid !== undefined && { pid: choice.existingPid }),
        async stop() {},
      };
    }
    throw new Error(
      `--no-metro was passed, but no Metro is responding on http://${host}:${choice.port}.`,
    );
  }

  if (choice.existingPid !== undefined && choice.matchesConfig) {
    if (await isMetroReady(host, choice.port)) {
      return {
        port: choice.port,
        host,
        hostMode: options.hostMode,
        reused: true,
        pid: choice.existingPid,
        async stop() {},
      };
    }
  }

  const previousRecord = readMetroRecord(choice.port);
  const shouldClear =
    (choice.existingPid !== undefined && !choice.matchesConfig) ||
    shouldClearMetroCache({
      forceClear: options.clear,
      ...(options.serviceEnv.serviceOrigin !== undefined && {
        currentServiceOrigin: options.serviceEnv.serviceOrigin,
      }),
      ...(previousRecord?.serviceOrigin !== undefined && {
        lastServiceOrigin: previousRecord.serviceOrigin,
      }),
      hasLastRecord: previousRecord !== undefined,
    });

  if (choice.existingPid !== undefined && choice.ownedByCheckout) {
    console.log(`Restarting this checkout's Metro on port ${choice.port} with updated settings...`);
    await stopPid(choice.existingPid);
    removeMetroRecord(choice.port);
  }

  const metroEnv: NodeJS.ProcessEnv = { ...options.baseEnv };
  if (options.serviceEnv.serviceOrigin !== undefined) {
    metroEnv["EXPO_PUBLIC_SIGO_SERVICE_ORIGIN"] = options.serviceEnv.serviceOrigin;
  } else {
    delete metroEnv["EXPO_PUBLIC_SIGO_SERVICE_ORIGIN"];
  }
  if (options.serviceEnv.easProjectId !== undefined) {
    metroEnv["EXPO_PUBLIC_EAS_PROJECT_ID"] = options.serviceEnv.easProjectId;
  }

  const args = [
    "--filter",
    "@sigo/mobile",
    "start",
    options.hostMode === "lan" ? "--lan" : "--localhost",
    "--port",
    String(choice.port),
    ...(shouldClear ? ["--clear"] : []),
  ];

  let logPath: string | undefined;
  let logFd: number | undefined;
  if (options.detach) {
    logPath = join(mobileStateDir(), `metro-${choice.port}.log`);
    logFd = openSync(logPath, "w");
  }

  const child = spawn("pnpm", args, {
    cwd: repositoryRoot,
    env: metroEnv,
    detached: options.detach,
    stdio: logFd !== undefined ? ["ignore", logFd, logFd] : "inherit",
  });
  if (logFd !== undefined) closeSync(logFd);

  const pid = child.pid;
  if (pid === undefined) throw new Error("Failed to spawn Metro bundler.");

  await waitForMetroReady(host, choice.port, child, logPath);
  const actualPid = listeningPid(choice.port) ?? pid;
  writeMetroRecord({
    pid: actualPid,
    port: choice.port,
    mobileDir: options.mobileDir,
    hostMode: options.hostMode,
    ...(options.serviceEnv.serviceOrigin !== undefined && {
      serviceOrigin: options.serviceEnv.serviceOrigin,
    }),
    startedAt: new Date().toISOString(),
  });

  if (options.detach) {
    child.unref();
    return {
      port: choice.port,
      host,
      hostMode: options.hostMode,
      reused: false,
      pid: actualPid,
      ...(logPath !== undefined && { logPath }),
      async stop() {},
    };
  }

  return {
    port: choice.port,
    host,
    hostMode: options.hostMode,
    reused: false,
    pid: actualPid,
    async stop() {
      await stopPid(actualPid);
      if (pid !== actualPid) await stopPid(pid);
      removeMetroRecord(choice.port);
    },
  };
}
