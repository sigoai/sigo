import { startCompanion, type Companion } from "@sigo/companion/daemon";
import { describeCompanionHolder } from "@sigo/environment/contract";

import { companionConfigSchema, type CompanionReport } from "./companion-protocol.ts";

// Companion child process for the dev entrypoint (forked by companion-supervisor.ts with `--import source-hooks.ts`).
// Waits for configuration over IPC from the parent, starts Companion, and reports the bound port plus the Local workbench URL with a single-use token;
// stops and exits on SIGTERM or parent disconnect. The parent restarts this process whenever source files change.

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
  // environmentName() reads this in the Companion process (contexts/environment).
  if (config.computerName) process.env["SIGO_COMPUTER_NAME"] = config.computerName;
  void startCompanion({
    host: "cli",
    stateDirectory: config.stateDirectory,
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
