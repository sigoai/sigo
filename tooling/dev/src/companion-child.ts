import { fileURLToPath } from "node:url";

import { startCompanion, type Companion } from "@sigo/companion/daemon";
import { describeCompanionHolder } from "@sigo/environment/contract";

import { companionConfigSchema, type CompanionReport } from "./companion-protocol.ts";

// Companion child process for the dev entrypoint (forked by companion-supervisor.ts with `--import source-hooks.ts`).
// Waits for configuration over IPC from the parent, starts Companion, and reports the bound port plus the Local workbench URL with a single-use token;
// stops and exits on SIGTERM or parent disconnect. The parent restarts this process whenever source files change.

/** The Companion CLI (`sigo`) next to the daemon entry, as resolved here: source under the dev hooks. */
const COMPANION_CLI = fileURLToPath(
  import.meta.resolve("@sigo/companion/daemon").replace(/daemon\.(ts|js)$/, "main.$1"),
);

function report(message: CompanionReport) {
  process.send?.(message);
}

let companion: Companion | undefined;
let stopping = false;

function stop() {
  if (stopping) return;
  stopping = true;
  // Same as `sigo start`: exit immediately once stop() finishes so lingering connections do not keep the process alive.
  void (companion?.stop() ?? Promise.resolve()).then(() => process.exit());
}

process.once("SIGTERM", stop);
// Pressing Ctrl+C in a terminal sends SIGINT to the whole process group: let the parent orchestrate shutdown (via SIGTERM) rather than exiting early here;
// if the parent dies, IPC disconnects and also triggers stop.
process.on("SIGINT", () => undefined);
process.once("disconnect", stop);

process.once("message", (raw: unknown) => {
  const config = companionConfigSchema.parse(raw);
  void startCompanion({
    host: "cli",
    stateDirectory: config.stateDirectory,
    // As `sigo start` does: the create menu's Antigravity runs the CLI's `chat agy` (the Chat bridge); without it, agy
    // starts plain and has no Chat. Run from source, with this process's source hooks.
    chatBridgeCommand: [process.execPath, ...process.execArgv, COMPANION_CLI, "chat"],
    coreSockets: [config.coreSocket],
    port: config.port,
    pageOrigins: config.pageOrigins,
    localSecret: config.localSecret,
    webAssets: config.webAssets,
  }).then(
    (result) => {
      if (result.kind === "already_running") {
        report({
          kind: "already_running",
          detail: describeCompanionHolder(result.holder).detail,
        });
        process.exit(1);
      }
      companion = result.companion;
      if (stopping) return stop();
      report({
        kind: "ready",
        port: companion.port,
        localWorkbenchUrl: companion.localWorkbenchUrl().href,
      });
    },
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
});
