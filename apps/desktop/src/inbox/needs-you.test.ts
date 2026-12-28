import { expect, test } from "nsh/test";

import {
  makeFixtureApproval,
  makeFixtureInboxEntry,
  makeFixtureQuestion,
  makeFixtureSidebarInbox,
} from "../shell/fixture-snapshots.ts";
import { type WaitingAgent, waitingAgents } from "./needs-you.ts";

const NOW = 1_800_000_000_000;

const question = (over: Parameters<typeof makeFixtureQuestion>[2]) =>
  makeFixtureQuestion("Run the tests?", ["Yes", "No"], { since: NOW, ...over });

const entries = [
  question({ terminalId: "new", title: "New" }),
  question({ terminalId: "old", title: "Old", since: (NOW - 60_000) / 1000 }),
  makeFixtureInboxEntry({ terminalId: "done", state: "Done" }),
];
const inbox = makeFixtureSidebarInbox({ entries });
const ids = (agents: readonly WaitingAgent[]) =>
  agents.map(({ target }) => (target.kind === "terminal" ? target.terminalId : target.taskId));

test("who waits longest is first, and an agent that waits for an approval is one of them", () => {
  expect(ids(waitingAgents(inbox))).toEqual(["old", "new"]);

  const approvals = [
    makeFixtureApproval({ createdAt: NOW - 90_000 }),
    makeFixtureApproval({ id: "operation-4", createdAt: NOW - 30_000 }),
    makeFixtureApproval({ id: "operation-2", terminalId: "old" }),
    makeFixtureApproval({ id: "operation-3", terminalId: "late", state: "approved" }),
  ];
  const all = waitingAgents(makeFixtureSidebarInbox({ entries, approvals }));
  expect(ids(all)).toEqual(["asks-approval", "old", "new"]);
  expect(all[0]?.name).toBe("Codex");
});
