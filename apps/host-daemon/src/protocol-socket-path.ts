import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

/** Keep the endpoint within the shorter macOS sun_path limit even for deeply nested state directories. */
export function environmentSocketPath(stateDirectory: string, purpose?: string): string {
  if (!process.getuid) throw new Error("The Computer service requires Unix domain sockets.");
  const directory = `/tmp/sigo-${process.getuid()}`;
  const identity = createHash("sha256").update(realpathSync(stateDirectory));
  if (purpose) identity.update("\0").update(purpose);
  return join(directory, `${identity.digest("hex")}.sock`);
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
