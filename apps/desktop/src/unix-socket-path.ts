import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";

/** New Rust Host daemon default state directory name under `$HOME` (ADR-0072). */
export const DEFAULT_RUST_STATE_DIR_NAME = ".sigo-host";

/** Filename of the native local Unix socket when it fits directly inside the state directory. */
export const DAEMON_SOCKET_FILE = "daemon.sock";

/** Safe direct Unix socket path length ceiling leaving room for generation suffixes and NUL byte. */
export const MAX_DIRECT_SOCKET_PATH_BYTES = process.platform === "darwin" ? 96 : 100;

export interface DaemonSocketEndpoint {
  readonly path: string;
  readonly isFallback: boolean;
}

export type UnixSocketSecurityErrorCode =
  | "missing"
  | "unexpected_file"
  | "wrong_owner"
  | "unsafe_mode"
  | "unreadable";

export class UnixSocketSecurityError extends Error {
  readonly code: UnixSocketSecurityErrorCode;
  readonly path: string;

  constructor(code: UnixSocketSecurityErrorCode, path: string, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "UnixSocketSecurityError";
    this.code = code;
    this.path = path;
  }
}

/** Resolve the Rust Host daemon state directory (`SIGO_STATE_DIR` or `<HOME>/.sigo-host`). */
export function defaultProtoStateDirectory(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  const explicit = env["SIGO_STATE_DIR"];
  if (explicit && explicit.length > 0) return explicit;
  return join(home, DEFAULT_RUST_STATE_DIR_NAME);
}

function currentEuid(): number {
  const euid = process.geteuid?.() ?? process.getuid?.();
  if (euid === undefined) {
    throw new UnixSocketSecurityError(
      "unreadable",
      "",
      "Unix domain socket ownership checks require a POSIX UID.",
    );
  }
  return euid;
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function canonicalizePrefix(absolutePath: string): string {
  try {
    return realpathSync(absolutePath);
  } catch (error: unknown) {
    if (!isErrno(error, "ENOENT")) throw error;
    const parent = dirname(absolutePath);
    if (parent === absolutePath) return absolutePath;
    const base = canonicalizePrefix(parent);
    const name = basename(absolutePath);
    return name ? join(base, name) : base;
  }
}

/**
 * Resolves an absolute path by canonicalizing the deepest existing ancestor and appending any
 * remaining components, matching `crates/sigo-daemon/src/paths.rs::canonical_path`.
 */
export function canonicalPath(target: string): string {
  return canonicalizePrefix(resolve(target));
}

/** Short private fallback directory `/tmp/sigo-<euid>`, matching `paths.rs::fallback_socket_dir`. */
export function fallbackSocketDir(): string {
  return `/tmp/sigo-${currentEuid()}`;
}

/**
 * Computes the local Unix socket path for `stateDirectory`:
 * `<canonical>/daemon.sock` when within `MAX_DIRECT_SOCKET_PATH_BYTES`, otherwise
 * `/tmp/sigo-<euid>/<sha256(canonical)>.sock`.
 */
export function resolveDaemonSocketEndpoint(stateDirectory: string): DaemonSocketEndpoint {
  const canonical = canonicalPath(stateDirectory);
  const direct = join(canonical, DAEMON_SOCKET_FILE);
  if (Buffer.byteLength(direct, "utf8") <= MAX_DIRECT_SOCKET_PATH_BYTES) {
    return { path: direct, isFallback: false };
  }
  const hash = createHash("sha256").update(Buffer.from(canonical, "utf8")).digest("hex");
  return {
    path: join(fallbackSocketDir(), `${hash}.sock`),
    isFallback: true,
  };
}

function lstatOrThrow(target: string): Stats {
  try {
    return lstatSync(target);
  } catch (error: unknown) {
    if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
      throw new UnixSocketSecurityError(
        "missing",
        target,
        `Native socket missing: ${target}`,
        error,
      );
    }
    throw new UnixSocketSecurityError(
      "unreadable",
      target,
      `Could not inspect native socket path: ${target}`,
      error,
    );
  }
}

function verifyOwner(target: string, stats: Stats, euid: number): void {
  if (stats.uid !== euid) {
    throw new UnixSocketSecurityError("wrong_owner", target, `Wrong owner on ${target}`);
  }
}

function verifyPrivateDir(dir: string, euid: number): void {
  const stats = lstatOrThrow(dir);
  if (!stats.isDirectory()) {
    throw new UnixSocketSecurityError(
      "unexpected_file",
      dir,
      `Expected private directory at ${dir}`,
    );
  }
  verifyOwner(dir, stats, euid);
  if ((stats.mode & 0o777) !== 0o700) {
    throw new UnixSocketSecurityError(
      "unsafe_mode",
      dir,
      `Unsafe permissions on ${dir}: expected mode 700`,
    );
  }
}

function verifyPrivateSocket(socketPath: string, euid: number): void {
  const stats = lstatOrThrow(socketPath);
  if (!stats.isSocket()) {
    throw new UnixSocketSecurityError(
      "unexpected_file",
      socketPath,
      `Unexpected filesystem entry at ${socketPath}`,
    );
  }
  verifyOwner(socketPath, stats, euid);
  if ((stats.mode & 0o777) !== 0o600) {
    throw new UnixSocketSecurityError(
      "unsafe_mode",
      socketPath,
      `Unsafe permissions on ${socketPath}: expected mode 600`,
    );
  }
}

function isValidSocketGeneration(stablePath: string, target: string): boolean {
  if (target.includes("/") || target.includes("\\")) return false;
  const base = basename(stablePath);
  const ext = extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  const prefix = (stem || "daemon").slice(0, 32);
  if (!target.startsWith(`${prefix}-`) || !target.endsWith(".sock")) return false;
  const hex = target.slice(prefix.length + 1, -".sock".length);
  return /^[0-9a-f]{16}$/.test(hex);
}

/**
 * Inspects the native daemon Unix socket and its parent directory without creating any files,
 * matching `crates/sigo-daemon/src/paths.rs::inspect_native_socket`.
 */
export function inspectNativeDaemonSocket(stateDirectory: string): DaemonSocketEndpoint {
  const endpoint = resolveDaemonSocketEndpoint(stateDirectory);
  const parent = dirname(endpoint.path);
  const euid = currentEuid();

  verifyPrivateDir(parent, euid);
  const meta = lstatOrThrow(endpoint.path);

  if (meta.isSymbolicLink()) {
    verifyOwner(endpoint.path, meta, euid);
    let target: string;
    try {
      target = readlinkSync(endpoint.path);
    } catch (error: unknown) {
      throw new UnixSocketSecurityError(
        "unreadable",
        endpoint.path,
        `Could not read socket symlink: ${endpoint.path}`,
        error,
      );
    }
    if (!isValidSocketGeneration(endpoint.path, target)) {
      throw new UnixSocketSecurityError(
        "unexpected_file",
        endpoint.path,
        `Unexpected socket symlink target at ${endpoint.path}`,
      );
    }
    verifyPrivateSocket(join(parent, target), euid);
    return endpoint;
  }

  verifyPrivateSocket(endpoint.path, euid);
  return endpoint;
}
