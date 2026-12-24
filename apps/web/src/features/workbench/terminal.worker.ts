import { createVtRuntime, loadParser } from "@sigo/terminal-engine/parser";

import { TerminalFeed } from "./terminal-feed.ts";
import type { TerminalWorkerCommand, TerminalWorkerEvent } from "./terminal-port.ts";

// One Worker per open terminal: parsing never blocks the page or another terminal.

function post(event: TerminalWorkerEvent, transfer: Transferable[] = []): void {
  self.postMessage(event, { transfer });
}

const feed = loadParser()
  .then(createVtRuntime)
  .then(
    (runtime) =>
      new TerminalFeed({
        createTerminal: (cols, rows) => runtime.createTerminal(cols, rows),
        post,
      }),
  );
feed.catch(() => post({ kind: "failed" }));

// Commands wait for the parser in the order they arrived.
self.addEventListener("message", ({ data, ports }: MessageEvent<TerminalWorkerCommand>) => {
  void feed.then(
    (ready) => {
      ready.handle(data, ports[0]);
      if (data.kind === "close") self.close();
    },
    () => undefined,
  );
});
