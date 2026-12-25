import { threadScene } from "./chat-scenes.ts";
import { mountChat, readFixtureState } from "./mount-chat.tsx";

export const FIXTURE_BOARD = "ChatPanel";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 380 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desk", panel: "menu" },
  { platform: "desk", panel: "page" },
  { platform: "desk", panel: "password" },
  { platform: "desk", panel: "signIn" },
  { platform: "desk", panel: "stop" },
  { platform: "desk", panel: "whole" },
] as const;

const { panel = "menu" } = await readFixtureState();

mountChat(threadScene(panel === "whole" ? "unavailable" : panel, Date.now()));
