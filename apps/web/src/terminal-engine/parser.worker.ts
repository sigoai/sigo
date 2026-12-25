import { createVtRuntime, loadParser } from "@sigo/terminal-engine/parser";

import { COLS, CONTENT, ROWS } from "./content.ts";

const runtime = await createVtRuntime(await loadParser());
const terminal = runtime.createTerminal(COLS, ROWS);
terminal.write(new TextEncoder().encode(CONTENT));
const screen = terminal.takeScreen(true);
self.postMessage(screen, {
  transfer: [screen.info.buffer, screen.rows.buffer, screen.cells.buffer, screen.extras.buffer],
});
