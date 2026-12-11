import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import { missing } from "./daemon-registration.ts";
import { CliFailure } from "./output.ts";

/** Resolve once so a concurrent promotion cannot redirect a queued service launch. */
export async function currentRuntime(home: string): Promise<string> {
  try {
    const store = await realpath(join(home, ".sigo", "runtime"));
    const versions = join(store, "versions");
    const current = join(store, "current");
    if (!(await lstat(versions)).isDirectory() || !(await lstat(current)).isSymbolicLink())
      throw new Error("Invalid runtime store.");
    const release = await realpath(current);
    if (dirname(release) !== versions || !/^[A-Za-z0-9][A-Za-z0-9.+_-]*$/.test(basename(release)))
      throw new Error("Invalid runtime version.");
    const executable = join(release, "sigo");
    if (/\p{Cc}/u.test(executable) || !(await lstat(executable)).isFile())
      throw new Error("Invalid runtime executable.");
    await access(executable, constants.X_OK);
    return executable;
  } catch {
    throw new CliFailure(
      "failed",
      "The Sigo runtime is unavailable. Use a trusted Sigo installer to restore it.",
      "sigo update",
    );
  }
}

/** Seed an empty store from the bundled release. Removed by SIGO-697 when `sigo update` owns bootstrap. */
export async function bootstrapRuntime(home: string, executable: string): Promise<void> {
  const root = join(home, ".sigo", "runtime");
  const current = join(root, "current");
  try {
    await lstat(current);
    return;
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const versions = join(root, "versions");
  await mkdir(versions, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(versions, ".desktop-"));
  try {
    const staged = join(temporary, "sigo");
    await copyFile(executable, staged);
    await chmod(staged, 0o700);
    const digest = await hashExecutable(staged);
    const version = `desktop-${digest}`;
    const target = join(versions, version);
    try {
      await rename(temporary, target);
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          "code" in error &&
          ["EEXIST", "ENOTEMPTY"].includes(String(error.code))
        )
      )
        throw error;
      if ((await hashExecutable(join(target, "sigo"))) !== digest)
        throw new Error("The staged Sigo runtime is invalid.", { cause: error });
    }
    // One atomic, exclusive publication. A retry can reuse the complete version directory.
    await symlink(join("versions", version), current);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function hashExecutable(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** Require a notarized Developer ID executable and enforce the Desktop signing team when supplied. */
export async function verifyRuntimeSignature(
  executable: string,
  desktopTeam?: string,
): Promise<void> {
  if (process.platform !== "darwin") return;
  const developerId =
    'identifier "sh.sigo.cli" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
  const requirement = desktopTeam
    ? `${developerId} and certificate leaf[subject.OU] = "${desktopTeam}"`
    : developerId;
  try {
    await promisify(execFile)(
      "/usr/bin/codesign",
      ["--verify", "--strict", "--check-notarization", `-R=${requirement}`, executable],
      { timeout: 20_000 },
    );
  } catch {
    throw new CliFailure("failed", "The Sigo runtime must be signed and notarized.", "sigo update");
  }
}
