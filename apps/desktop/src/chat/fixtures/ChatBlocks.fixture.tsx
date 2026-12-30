import { blockScene } from "./chat-scenes.ts";
import { mountChat, readFixtureState } from "./mount-chat.tsx";

export const FIXTURE_BOARD = "ChatBlocks";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 680 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { block: "markdown" },
  { block: "files" },
  { block: "files-remote" },
  { block: "attachments" },
  { block: "notices" },
  { block: "agents" },
  { block: "turn" },
] as const;

const { block = "markdown" } = await readFixtureState();

mountChat(blockScene(block));
