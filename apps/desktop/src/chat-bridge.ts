import { homedir } from "node:os";
import { join } from "node:path";

import { chatBridgeMain } from "@sigo/conversations/server";

// `sigo chat <agent>` for a Desktop-hosted Host daemon (ADR-0012): the create menu's Antigravity runs this file as a
// terminal's program, with the Electron binary acting as Node (`ELECTRON_RUN_AS_NODE`), so Desktop needs no CLI.
const stateDirectory = process.env.SIGO_STATE_DIR || join(homedir(), ".sigo");
process.exit(await chatBridgeMain(process.argv.slice(2), join(stateDirectory, "chat-bridges")));
