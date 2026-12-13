import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Keep the endpoint within the shorter macOS sun_path limit even for deeply nested state directories. */
export function environmentSocketPath(stateDirectory: string, purpose?: string): string {
  if (!process.getuid) throw new Error("The Computer service requires Unix domain sockets.");
  const directory = `/tmp/sigo-${process.getuid()}`;
  const identity = createHash("sha256").update(realpathSync(stateDirectory));
  if (purpose) identity.update("\0").update(purpose);
  return join(directory, `${identity.digest("hex")}.sock`);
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

export function isSocketGeneration(stable: string, target: string): boolean {
  const prefix = basename(stable, ".sock").slice(0, 32);
  return target.startsWith(`${prefix}-`) && /^[a-f0-9]{32}-[a-f0-9]{16}\.sock$/.test(target);
}

/** A stable native endpoint may reference one generation in the same owner-only directory. */
export function resolvePrivateEnvironmentSocket(stable: string): void {
  ensurePrivateSocketDirectory(dirname(stable));
  const stat = lstatSync(stable);
  if (!stat.isSymbolicLink()) {
    verifyPrivateEnvironmentSocket(stable);
    return;
  }
  if (stat.uid !== process.getuid?.()) throw new UnsafeNativeSocket(stable, "600", "owner");
  const target = readlinkSync(stable);
  if (!isSocketGeneration(stable, target)) throw new UnsafeNativeSocket(stable, "600", "type");
  verifyPrivateEnvironmentSocket(join(dirname(stable), target));
}
