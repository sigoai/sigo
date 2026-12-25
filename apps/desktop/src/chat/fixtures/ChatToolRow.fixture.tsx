import { toolScene } from "./chat-scenes.ts";
import { mountChat, readFixtureState } from "./mount-chat.tsx";

export const FIXTURE_BOARD = "ChatToolRow";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 360 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { kind: "group", status: "done", expanded: "false" },
  { kind: "command", status: "done", expanded: "false" },
  { kind: "command", status: "running", expanded: "false" },
  { kind: "command", status: "failed", expanded: "false" },
  { kind: "command", status: "interrupted", expanded: "false" },
  { kind: "file", status: "done", expanded: "false" },
  { kind: "edit", status: "done", expanded: "false" },
  { kind: "search", status: "done", expanded: "false" },
  { kind: "thinking", status: "done", expanded: "false" },
  { kind: "other", status: "done", expanded: "false" },
] as const;

const { kind = "command", status = "done" } = await readFixtureState();

mountChat(toolScene(kind, status));
