import { link, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { missing } from "./daemon-registration.ts";

export async function installCommandShim(contents: string, directory: string): Promise<string> {
  if (!isAbsolute(directory) || /\p{Cc}/u.test(directory))
    throw new Error("Choose an absolute path for the Sigo command.");
  await mkdir(directory, { recursive: true, mode: 0o755 });
  const target = join(directory, "sigo");
  const existing = await lstat(target).then(
    (info) => info,
    (error: unknown) => {
      if (!missing(error)) throw error;
    },
  );
  if (existing) {
    if (existing.isFile() && (await readFile(target, "utf8")) === contents) return target;
    throw new Error("A different command already exists at the selected path.");
  }
  const temporary = await mkdtemp(join(directory, ".sigo-install-"));
  try {
    const staging = join(temporary, "sigo");
    await writeFile(staging, contents, { mode: 0o755 });
    // Publish without replacing an entry created by another installer.
    await link(staging, target);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return target;
}
