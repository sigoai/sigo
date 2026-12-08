// Real isolated core: temporary HOME / XDG, explicit HC_SOCKET, stops the core and removes the directory on exit (docs/agents/acceptance.md).
// Used only when SIGO_TEST_HC is set.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

const readSchema = z.object({ complete: z.boolean(), text: z.string() });
const getSchema = z.object({ cols: z.number().int(), rows: z.number().int() });

export interface CoreRead {
  readonly cols: number;
  readonly rows: number;
  readonly text: string;
  /** Whether core returned all requested scrollback lines; if false, core has a smaller scrollback cap and returned only what it kept. */
  readonly complete: boolean;
  readonly version: string;
}

/**
 * Feed `bytes` verbatim into a terminal in an isolated core (`stty raw` disables output processing so the PTY does not rewrite newlines),
 * wait for the screen to settle, then read screen and scrollback text via `hc read --lines`.
 */
export function readThroughCore(hc: string, bytes: Uint8Array, historyLines: number): CoreRead {
  // Socket paths have a length limit, so use /tmp instead of a deeper temp directory.
  const root = mkdtempSync("/tmp/sigo-vt-core.");
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    HC_SESSION: `sigo-vt-${process.pid}`,
    HC_SOCKET: join(root, "core.sock"),
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const run = (...args: string[]) => execFileSync(hc, args, { env, encoding: "utf8", cwd: root });
  try {
    const version = run("--version").trim();
    run("server", "start");
    const file = join(root, "stream.bin");
    writeFileSync(file, bytes);
    run(
      "run",
      "--bg",
      "--no-parent",
      "--no-notify",
      "--name",
      "feed",
      "sh",
      "-c",
      `stty raw -echo; cat '${file}'; exec sleep 600`,
    );
    const size = getSchema.parse(JSON.parse(run("get", "feed", "--json")));
    let previous = "";
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const read = readSchema.parse(
        JSON.parse(run("read", "feed", "--json", "--lines", String(historyLines))),
      );
      if (read.text === previous && read.text !== "")
        return { ...size, text: read.text, complete: read.complete, version };
      previous = read.text;
      execFileSync("sleep", ["0.2"]);
    }
    throw new Error("core 画面一直没稳定下来");
  } finally {
    try {
      run("server", "stop");
    } catch {
      // Stop fails if core has already exited; safe to ignore.
    }
    rmSync(root, { recursive: true, force: true });
  }
}
