import { makeFixtureInboxEntry, makeFixtureSidebarInbox } from "../../shell/fixture-snapshots.ts";
import { threadScene } from "./chat-scenes.ts";
import { mountChat, readFixtureState } from "./mount-chat.tsx";

export const FIXTURE_BOARD = "ChatThread";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 720, height: 720 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { state: "question" },
  { state: "longOptions" },
  { state: "many" },
  { state: "several" },
  { state: "longList" },
  { state: "permission" },
  { state: "page" },
  { state: "password" },
  { state: "signIn" },
  { state: "answeredElsewhere" },
  { state: "next" },
  { state: "last" },
  { state: "working" },
  { state: "agents" },
  { state: "queued" },
  { state: "result" },
  { state: "sent" },
  { state: "loading" },
  { state: "notStarted" },
  { state: "unavailable" },
  { state: "error" },
] as const;

const { state = "question" } = await readFixtureState();
const waits = makeFixtureInboxEntry({ terminalId: "t2", title: "Iris" });

mountChat(
  // The board calls the plain question `question`, and `RequestCard` calls it `options`.
  threadScene(state === "question" ? "options" : state, Date.now()),
  state === "next" ? makeFixtureSidebarInbox({ entries: [waits] }) : undefined,
);
