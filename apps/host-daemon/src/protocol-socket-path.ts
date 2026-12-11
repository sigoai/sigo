import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

/** Keep the endpoint within the shorter macOS sun_path limit even for deeply nested state directories. */
export function environmentSocketPath(stateDirectory: string): string {
  if (!process.getuid) throw new Error("The Computer service requires Unix domain sockets.");
  const directory = `/tmp/sigo-${process.getuid()}`;
  const hash = createHash("sha256").update(realpathSync(stateDirectory)).digest("hex");
  return join(directory, `${hash}.sock`);
}

export class UnsafeNativeSocket extends Error {
  readonly path: string;
  readonly mode: "700" | "600";
  readonly reason: "type" | "owner" | "mode";

  constructor(path: string, mode: "700" | "600", reason: UnsafeNativeSocket["reason"]) {
    super("The Computer service requires a private socket and socket directory.");
    this.path = path;
    this.mode = mode;
    this.reason = reason;
  }
}

function verifyPrivatePath(path: string, mode: "700" | "600"): void {
  const info = lstatSync(path);
  if (!(mode === "700" ? info.isDirectory() : info.isSocket()))
    throw new UnsafeNativeSocket(path, mode, "type");
  if (info.uid !== process.getuid?.()) throw new UnsafeNativeSocket(path, mode, "owner");
  if ((info.mode & 0o777) !== Number.parseInt(mode, 8))
    throw new UnsafeNativeSocket(path, mode, "mode");
}

export function ensurePrivateSocketDirectory(directory: string): void {
  verifyPrivatePath(directory, "700");
}

export function verifyPrivateEnvironmentSocket(path: string): void {
  verifyPrivatePath(path, "600");
}

export function inspectNativeDaemonSocket(stateDirectory: string): string {
  const path = environmentSocketPath(stateDirectory);
  ensurePrivateSocketDirectory(dirname(path));
  verifyPrivateEnvironmentSocket(path);
  return path;
}
