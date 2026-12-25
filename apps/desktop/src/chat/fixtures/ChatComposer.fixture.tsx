import { limitsScene, threadScene } from "./chat-scenes.ts";
import { mountChat, readFixtureState } from "./mount-chat.tsx";

export const FIXTURE_BOARD = "ChatComposer";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 380 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { agent: "claude", state: "idle" },
  { agent: "claude", state: "working" },
  { agent: "claude", state: "limitNear" },
] as const;

const { state = "idle" } = await readFixtureState();

mountChat(
  state === "working"
    ? threadScene("working", Date.now())
    : limitsScene(state === "limitNear" ? "near" : "normal", Date.now()),
);
