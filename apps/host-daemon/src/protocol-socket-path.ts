import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Keep the endpoint within the shorter macOS sun_path limit even for deeply nested state directories. */
export function environmentSocketPath(stateDirectory: string): string {
  if (!process.getuid) throw new Error("The Computer service requires Unix domain sockets.");
  const directory = `/tmp/sigo-${process.getuid()}`;
  const hash = createHash("sha256").update(realpathSync(stateDirectory)).digest("hex");
  return join(directory, `${hash}.sock`);
}

export function ensurePrivateSocketDirectory(directory: string): void {
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700)
    throw new Error("The Computer service socket directory must be private.");
}

export function verifyPrivateEnvironmentSocket(path: string): void {
  const info = lstatSync(path);
  if (!info.isSocket() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o600)
    throw new Error("The Computer service endpoint must be a private socket.");
}

export function isSocketGeneration(stable: string, target: string): boolean {
  const prefix = basename(stable, ".sock").slice(0, 32);
  return target.startsWith(`${prefix}-`) && /^[a-f0-9]{32}-[a-f0-9]{16}\.sock$/.test(target);
}

/** A stable native endpoint may reference one generation in the same owner-only directory. */
export function resolvePrivateEnvironmentSocket(stable: string): void {
  const stat = lstatSync(stable);
  if (!stat.isSymbolicLink()) {
    verifyPrivateEnvironmentSocket(stable);
    return;
  }
  const target = readlinkSync(stable);
  if (stat.uid !== process.getuid?.() || !isSocketGeneration(stable, target))
    throw new Error("The Computer service endpoint references an invalid generation.");
  verifyPrivateEnvironmentSocket(join(dirname(stable), target));
}
