import { constants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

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
