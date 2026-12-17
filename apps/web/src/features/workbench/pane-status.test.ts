import type { InboxEntry, InboxGroup, InboxMark } from "@sigo/terminals/contract";
import { NO_INBOX_MARK } from "@sigo/terminals/contract";
import { expect, test } from "vitest";

import {
  agentLabel,
  agoLabel,
  exitLabel,
  holderName,
  lostLabel,
  otherInputLabel,
  otherInputNoticeLabel,
  paneAttention,
  paneEntry,
  undeliveredKey,
  waitedLabel,
  waitingEntries,
} from "./pane-status.ts";

// G3 pane title bar and attention bar: "N more need you" matches sidebar badge counts, durations in minutes, and holder labels.

const STATE = {
  attention: "needs_you",
  active: "in_progress",
  done: "done",
  idle: "idle",
} as const;

function entry(
  terminalId: string,
  group: InboxGroup,
  options: { mark?: Partial<InboxMark>; parent?: string; since?: number; coreId?: string } = {},
): InboxEntry {
  const reference = { environmentId: "env", coreId: options.coreId ?? "core", terminalId };
  return {
    reference,
    createdAt: 1,
    group,
    state: STATE[group],
    title: terminalId,
    agent: null,
    kind: null,
    message: null,
    progress: null,
    since: options.since ?? 0,
    turn: 0,
    parent: options.parent ? { ...reference, terminalId: options.parent } : null,
    cwd: null,
    request: null,
    mark: { ...NO_INBOX_MARK, ...options.mark },
  };
}

const at = (terminalId: string, coreId = "core") => ({ environmentId: "env", coreId, terminalId });

test("窗格条目按环境、core、地址找；没上报的终端没有条目", () => {
  const entries = [entry("t1", "active"), entry("t2", "idle", { coreId: "other" })];
  expect(paneEntry(entries, at("t1"))?.group).toBe("active");
  expect(paneEntry(entries, at("t2"))).toBeUndefined();
  expect(paneEntry(entries, at("t9"))).toBeUndefined();
});

test("只有等你处理的窗格有回复条", () => {
  const entries = [entry("t1", "active"), entry("t2", "done")];
  expect(paneAttention(entries, at("t1"))).toBeUndefined();
  expect(paneAttention(entries, at("t2"))).toBeUndefined();
  expect(paneAttention(entries, at("t9"))).toBeUndefined();
});

test("还有 N 个在等你：侧栏角标的数减去自己，计入需要处理的子 Agent，静音、稍后提醒中的不算", () => {
  const entries = [
    entry("t1", "attention", { since: 5 }),
    entry("t2", "attention"),
    entry("t3", "attention", { mark: { muted: true } }),
    entry("t4", "attention", { mark: { snoozedUntil: 99 } }),
    entry("t5", "attention", { parent: "t6" }),
    entry("t6", "active"),
    entry("t7", "attention", { coreId: "other" }),
  ];
  // Request on t5 puts the parent row into Needs you; the t5 request itself is counted.
  expect(waitingEntries(entries).map(({ reference }) => reference.terminalId)).toEqual([
    "t1",
    "t2",
    "t5",
    "t7",
  ]);
  expect(paneAttention(entries, at("t1"))).toEqual({ since: 5, others: 3 });
  // Self is muted: still shows the attention bar, though excluded from the badge count.
  expect(paneAttention(entries, at("t3"))).toEqual({ since: 0, others: 4 });
  expect(paneAttention([entry("t1", "attention")], at("t1"))).toEqual({ since: 0, others: 0 });
});

test("waitedLabel formats under one minute as just now, then minutes and hours", () => {
  const minute = 60_000;
  expect(waitedLabel(null, 0)).toBe("");
  expect(waitedLabel(1000, 1000 + 59_000)).toBe("just now");
  expect(waitedLabel(0, 4 * minute + 30_000)).toBe("4 min");
  expect(waitedLabel(0, 59 * minute)).toBe("59 min");
  expect(waitedLabel(0, 125 * minute)).toBe("2 hr");
  // Future timestamps caused by clock skew clamp to just now.
  expect(waitedLabel(5 * minute, 0)).toBe("just now");
});

test("holderName uses device display name, Another device fallback, and This computer or Another pane for local owner", () => {
  expect(holderName({ kind: "device", name: "iPhone" }, false)).toBe("iPhone");
  expect(holderName({ kind: "device", name: " " }, true)).toBe("Another device");
  expect(holderName({ kind: "device", name: null }, false)).toBe("Another device");
  expect(holderName(undefined, false)).toBe("Another device");
  expect(holderName({ kind: "computer" }, false)).toBe("This computer");
  expect(holderName({ kind: "computer" }, true)).toBe("Another pane");
  expect(otherInputLabel("iPhone")).toBe("iPhone just typed");
  expect(otherInputLabel("This computer")).toBe("This computer just typed");
});

// Pane error states copy (DeskStatePanes board).

test("exitLabel formats exit code and relative elapsed time, omitting code when terminated by signal", () => {
  const now = 10 * 60_000;
  expect(exitLabel(1, now - 2 * 60_000, now)).toBe("Process exited · code 1 · 2 min ago");
  expect(exitLabel(0, now - 10_000, now)).toBe("Process exited · code 0 · just now");
  expect(exitLabel(null, null, now)).toBe("Process exited");
  expect(agoLabel(null, now)).toBe("");
  expect(agoLabel(now, now)).toBe("just now");
  expect(agoLabel(now - 59_000, now)).toBe("just now");
  expect(agoLabel(now - 60_000, now)).toBe("1 min ago");
  expect(agoLabel(now - 2 * 3_600_000, now + 2 * 3_600_000)).toBe("4 hr ago");
});

test("lostLabel formats computer name and unreachable duration", () => {
  const now = 10 * 60_000;
  expect(lostLabel("vps-tokyo", now - 3 * 60_000, now)).toBe(
    "vps-tokyo unreachable for 3 min · this is the view from before it went offline; the agent keeps running",
  );
  expect(lostLabel("Alex's Mac", now, now)).toBe(
    "Alex's Mac just went unreachable · this is the view from before it went offline; the agent keeps running",
  );
  expect(lostLabel("Alex's Mac", now - 59_000, now)).toBe(
    "Alex's Mac just went unreachable · this is the view from before it went offline; the agent keeps running",
  );
  expect(lostLabel("vps-tokyo", now - 2 * 3_600_000, now)).toBe(
    "vps-tokyo unreachable for 2 hr · this is the view from before it went offline; the agent keeps running",
  );
});

test("other-input notice uses single-space separation and echoes only short visible input", () => {
  expect(otherInputLabel("iPhone 17 Pro")).toBe("iPhone 17 Pro just typed");
  expect(otherInputLabel("Another device")).toBe("Another device just typed");
  expect(otherInputNoticeLabel("iPhone 17 Pro")).toBe("iPhone 17 Pro just typed in this terminal");
  expect(otherInputNoticeLabel("This computer")).toBe("This computer just typed in this terminal");
  expect(undeliveredKey("y")).toBe("y");
  expect(undeliveredKey("y\r")).toBe("y");
  expect(undeliveredKey("\x1b[A")).toBeUndefined();
  expect(undeliveredKey("a very long pasted line")).toBeUndefined();
  expect(undeliveredKey(" ")).toBeUndefined();
});

test("agent 名：claude-code 显示成 claude，其余原样，没上报为空", () => {
  // `claude-code` is the status.app reported by real Claude Code via core (verified with hc get).
  expect(agentLabel("claude-code")).toBe("claude");
  expect(agentLabel("codex")).toBe("codex");
  expect(agentLabel("opencode")).toBe("opencode");
  expect(agentLabel("my-agent")).toBe("my-agent");
  expect(agentLabel("constructor")).toBe("constructor");
  expect(agentLabel("  ")).toBeNull();
  expect(agentLabel(null)).toBeNull();
});
