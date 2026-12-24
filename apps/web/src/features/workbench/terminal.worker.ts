import { createVtRuntime, loadParser } from "@sigo/terminal-engine/parser";

import { TerminalFeed } from "./terminal-feed.ts";
import { serveTerminalWorker } from "./terminal-worker-host.ts";

// One Worker per open terminal: parsing never blocks the page or another terminal.
serveTerminalWorker(self, async (post) => {
  const runtime = await createVtRuntime(await loadParser());
  return new TerminalFeed({
    // The folder of each row, which the names of files in it count from.
    createTerminal: (cols, rows) => runtime.createTerminal(cols, rows, undefined, true),
    post,
  });
});
