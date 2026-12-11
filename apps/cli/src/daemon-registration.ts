import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { readRelayOrigin } from "@sigo/relay/contract";

import { CliFailure } from "./output.ts";

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

export function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!missing(error) || dirname(path) === path) throw error;
    return join(await canonicalPath(dirname(path)), basename(path));
  }
}

export interface DaemonRegistration {
  readonly home: string;
  readonly stateDirectory: string;
  readonly label: string;
  readonly definition: string;
  readonly logFile: string;
  readonly manager: "launchd" | "systemd";
  readonly environment: Readonly<Record<string, string>>;
}

export async function daemonRegistration(directory: string): Promise<DaemonRegistration> {
  if (process.platform !== "darwin" && process.platform !== "linux")
    throw new CliFailure("failed", "The Host daemon supports macOS and Linux.", "sigo --help");

  const home = homedir();
  const stateDirectory = await canonicalPath(resolve(directory));
  const service = readRelayOrigin(process.env.SIGO_SERVICE_ORIGIN ?? "https://api.sigo.sh");
  if (!service)
    throw new CliFailure(
      "usage",
      "SIGO_SERVICE_ORIGIN must be a Service origin.",
      "sigo daemon --help",
    );

  const label = `sh.sigo.daemon.${digest(service.origin)}.${digest(stateDirectory)}`;
  const manager = process.platform === "darwin" ? "launchd" : "systemd";
  const xdgConfig = process.env.XDG_CONFIG_HOME;
  const config = xdgConfig && isAbsolute(xdgConfig) ? xdgConfig : join(home, ".config");
  const definition =
    manager === "launchd"
      ? join(home, "Library", "LaunchAgents", `${label}.plist`)
      : join(config, "systemd", "user", `${label}.service`);
  const logFile = join(stateDirectory, "logs", `${label}.log`);
  if ([home, definition, logFile].some((path) => /\p{Cc}/u.test(path)))
    throw new CliFailure(
      "usage",
      "Service paths must not contain control characters.",
      "sigo daemon --help",
    );
  return {
    home,
    stateDirectory,
    label,
    definition,
    logFile,
    manager,
    environment: {
      HOME: home,
      SIGO_STATE_DIR: stateDirectory,
      SIGO_SERVICE_ORIGIN: service.origin,
      SIGO_DAEMON_MANAGED: "1",
    },
  };
}

export async function hasDefinition(registration: DaemonRegistration): Promise<boolean> {
  try {
    if ((await lstat(registration.definition)).isFile()) return true;
    throw new CliFailure(
      "failed",
      "The Host daemon service definition must be a regular file.",
      "sigo daemon status",
    );
  } catch (error) {
    if (!missing(error)) throw error;
    return false;
  }
}

/** Serialize the native operations and file changes. SQLite releases the lock on process exit. */
export async function withRegistrationLock<T>(
  registration: DaemonRegistration,
  action: () => Promise<T>,
): Promise<T> {
  const root = join(registration.home, ".sigo");
  await mkdir(root, { recursive: true, mode: 0o700 });
  using database = new DatabaseSync(join(root, "daemon-registration.lock"));
  database.exec("PRAGMA busy_timeout = 10000");
  try {
    database.exec("BEGIN IMMEDIATE");
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("errcode" in error) ||
      typeof error.errcode !== "number" ||
      ![5, 6].includes(error.errcode & 0xff)
    )
      throw error;
    throw new CliFailure(
      "failed",
      "Could not lock the Host daemon registration. Wait for the other operation to finish.",
      "sigo daemon status",
    );
  }
  return await action();
}
