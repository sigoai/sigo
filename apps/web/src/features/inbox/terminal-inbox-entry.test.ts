import { NO_INBOX_MARK, type InboxEntry, type TerminalInbox } from "@sigo/terminals/contract";
import { expect, test } from "vitest";

import { terminalInboxEntry } from "./terminal-inbox-entry.ts";

const entry = (terminalId: string, coreId = "core"): InboxEntry => ({
  reference: { environmentId: "env", coreId, terminalId },
  createdAt: 1,
  group: "attention",
  state: "needs_you",
  title: terminalId,
  agent: "claude-code",
  kind: "question",
  message: "Push now?",
  progress: null,
  since: 5,
  turn: 1,
  parent: null,
  cwd: null,
  request: null,
  mark: NO_INBOX_MARK,
});
const inbox: TerminalInbox = {
  entries: [entry("t1", "other-core"), entry("t1"), entry("t2")],
  fallback: null,
};

test("finds the entry of one terminal, and tells the same address on two cores apart", () => {
  const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };
  expect(terminalInboxEntry(inbox, reference)).toBe(inbox.entries[1]);
});

test("a terminal without a report, another computer, and an Inbox that has not arrived have no entry", () => {
  const reference = { environmentId: "env", coreId: "core", terminalId: "t3" };
  expect(terminalInboxEntry(inbox, reference)).toBeUndefined();
  expect(
    terminalInboxEntry(inbox, { environmentId: "env-2", coreId: "core", terminalId: "t1" }),
  ).toBeUndefined();
  expect(terminalInboxEntry(undefined, reference)).toBeUndefined();
});
