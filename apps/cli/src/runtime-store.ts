import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { missing } from "./daemon-registration.ts";
import { CliFailure } from "./output.ts";

async function linkedRuntime(store: string, pointer: string): Promise<string> {
  const versions = join(store, "versions");
  if (!(await lstat(versions)).isDirectory() || !(await lstat(pointer)).isSymbolicLink())
    throw new Error("Invalid runtime store.");
  const release = await realpath(pointer);
  if (dirname(release) !== versions || !/^[A-Za-z0-9][A-Za-z0-9.+_-]*$/.test(basename(release)))
    throw new Error("Invalid runtime version.");
  const executable = join(release, "sigo");
  if (/\p{Cc}/u.test(executable) || !(await lstat(executable)).isFile())
    throw new Error("Invalid runtime executable.");
  await access(executable, constants.X_OK);
  return executable;
}

export function runtimeStore(home: string): string {
  return join(home, ".sigo", "runtime");
}

/** Resolve once so a concurrent promotion cannot redirect a queued service launch. */
export async function currentRuntime(home: string): Promise<string> {
  try {
    const store = await realpath(runtimeStore(home));
    return await linkedRuntime(store, join(store, "current"));
  } catch {
    throw new CliFailure(
      "failed",
      "The Sigo runtime is unavailable. Use a trusted Sigo installer to restore it.",
      "sigo update",
    );
  }
}

function updaterAlive(file: string): boolean {
  using owner = new DatabaseSync(file);
  owner.exec("PRAGMA busy_timeout = 0");
  try {
    owner.exec("BEGIN IMMEDIATE");
    return false;
  } catch (error) {
    if (
      error instanceof Error &&
      "errcode" in error &&
      typeof error.errcode === "number" &&
      [5, 6].includes(error.errcode & 0xff)
    )
      return true;
    throw error;
  }
}

/** The supervisor may stage a candidate while its unique update transaction is still live. */
export async function selectedRuntime(home: string): Promise<string> {
  const store = await realpath(runtimeStore(home));
  const pending = join(store, "pending");
  try {
    if (!(await lstat(pending)).isSymbolicLink()) throw new Error("Invalid pending runtime.");
    const scratch = await realpath(pending);
    if (dirname(scratch) !== store || !/^\.update-[A-Za-z0-9]+$/.test(basename(scratch)))
      throw new Error("Invalid pending runtime directory.");
    const owner = join(scratch, "owner.lock");
    if (!(await lstat(owner)).isFile()) throw new Error("Invalid pending runtime owner.");
    if (updaterAlive(owner)) return await linkedRuntime(store, join(scratch, "candidate"));
  } catch (error) {
    if (!missing(error)) throw error;
  }
  return currentRuntime(home);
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
