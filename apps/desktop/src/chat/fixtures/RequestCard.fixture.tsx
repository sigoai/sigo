import { makeFixtureApproval, makeFixtureSidebarInbox } from "../../shell/fixture-snapshots.ts";
import { threadScene } from "./chat-scenes.ts";
import { mountChat, readFixtureState } from "./mount-chat.tsx";

export const FIXTURE_BOARD = "RequestCard";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 560, height: 360 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desk", requestMode: "options" },
  { platform: "desk", requestMode: "longOptions" },
  { platform: "desk", requestMode: "question" },
  { platform: "desk", requestMode: "many" },
  { platform: "desk", requestMode: "several" },
  { platform: "desk", requestMode: "longList" },
  { platform: "desk", requestMode: "permission" },
  { platform: "desk", requestMode: "longPermission" },
  { platform: "desk", requestMode: "approval" },
  { platform: "desk", requestMode: "approval-expired" },
  { platform: "desk", requestMode: "approval-unavailable" },
] as const;

const { requestMode = "options" } = await readFixtureState();
const [mode, over = "pending"] = requestMode.split("-");
const approval = makeFixtureApproval({
  terminalId: "t1",
  agent: "Claude Code",
  computerName: "MacBook Pro",
  target: "Mac mini",
  action: "Restart Sigo on Mac mini",
  state: over === "expired" || over === "unavailable" ? over : "pending",
});

mountChat(
  threadScene(requestMode, Date.now()),
  mode === "approval" ? makeFixtureSidebarInbox({ approvals: [approval] }) : undefined,
);
