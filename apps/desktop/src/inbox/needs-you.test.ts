import { expect, test } from "nsh/test";
import type { InboxEntrySliceVm, OperationApprovalSliceVm } from "sigo-native";

import {
  makeFixtureInboxEntry,
  makeFixtureQuestion,
  makeFixtureSidebarInbox,
} from "../shell/fixture-snapshots.ts";
import { nextWaiting, waitingAgents } from "./needs-you.ts";

const NOW = 1_800_000_000_000;

const question = (over: Partial<InboxEntrySliceVm>) =>
  makeFixtureQuestion("Run the tests?", ["Yes", "No"], { since: NOW, ...over });

const approval = (over: Partial<OperationApprovalSliceVm>): OperationApprovalSliceVm => ({
  id: "operation-1",
  origin: "local",
  agent: "codex",
  environmentId: "local",
  computerName: "This computer",
  computerOffline: false,
  coreId: "core",
  terminalId: "asks-approval",
  action: "Restart Computer service",
  target: "This computer",
  createdAt: NOW,
  expiresAt: NOW + 60_000,
  state: "pending",
  decidedBy: null,
  explainer: null,
  ...over,
});

const inbox = {
  ...makeFixtureSidebarInbox(),
  entries: [
    question({ terminalId: "new", title: "New" }),
    question({ terminalId: "old", title: "Old", since: (NOW - 60_000) / 1000 }),
    makeFixtureInboxEntry({ terminalId: "done", state: "Done" }),
  ],
};
const ids = (agents: readonly { readonly terminalId: string }[]) =>
  agents.map((agent) => agent.terminalId);

test("who waits longest is first, and an agent that waits for an approval is one of them", () => {
  expect(ids(waitingAgents(inbox))).toEqual(["old", "new"]);

  const approvals = [
    approval({ createdAt: NOW - 90_000 }),
    approval({ id: "operation-4", createdAt: NOW - 30_000 }),
    approval({ id: "operation-2", terminalId: "old" }),
    approval({ id: "operation-3", terminalId: "late", state: "approved" }),
  ];
  const all = waitingAgents({ ...inbox, approvals });
  expect(ids(all)).toEqual(["asks-approval", "old", "new"]);
  expect(all[0]?.name).toBe("Codex");
});

test("next goes round, and never to the one in front", () => {
  expect(nextWaiting(inbox, "")?.name).toBe("Old");
  expect(nextWaiting(inbox, "old")?.name).toBe("New");
  expect(nextWaiting(inbox, "new")?.name).toBe("Old");
  expect(nextWaiting({ ...inbox, entries: inbox.entries.slice(0, 1) }, "new")).toBe(undefined);
});
