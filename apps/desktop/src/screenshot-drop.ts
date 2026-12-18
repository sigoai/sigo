import { constants } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

import type { TerminalReference } from "@sigo/terminals/contract";

import { readBoundedFile } from "./clipboard-image.ts";
import type { HostDaemonEnvironment } from "./host-daemon-environment.ts";

/** macOS removes the floating thumbnail's file on drop completion. Copy it through the local core. */
export async function stageScreenshotDrop(
  environment: HostDaemonEnvironment,
  target: TerminalReference,
  path: string,
  signal: AbortSignal,
): Promise<string> {
  if (process.platform !== "darwin" || target.terminalId.includes("/") || !isAbsolute(path))
    throw new Error("Invalid screenshot drop.");
  const temp = await realpath(tmpdir());
  const temporaryItems = join(temp, "TemporaryItems");
  const item = relative(
    temporaryItems,
    path.startsWith("/var/") && temp.startsWith("/private/var/") ? `/private${path}` : path,
  );
  const [directory, file, ...nested] = item.split(sep);
  if (!directory?.startsWith("NSIRD_") || !file || nested.length) return path;
  if (/\p{Cc}/u.test(path)) throw new Error("Invalid screenshot drop.");

  const source = join(temporaryItems, directory, file);
  if ((await realpath(source)) !== source) throw new Error("Invalid screenshot drop.");

  // Read the temporary file before making any core calls. Core's terminal file transfer is limited to 8 MiB.
  signal.throwIfAborted();
  const screenshot = await readBoundedFile(source, constants.O_NOFOLLOW);
  signal.throwIfAborted();
  if (screenshot.kind !== "bytes") throw new Error("Screenshot exceeds the core file size limit.");
  return environment.stageScreenshot(target, file, screenshot.bytes, signal);
}
