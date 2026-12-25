import type { InboxEntry } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import {
  accountInboxView,
  connectionMessage,
  effectiveFilter,
  elapsed,
  entryMeta,
  inboxEntryForReference,
  inboxFallbackForReference,
  kindLabel,
  nextWaiting,
  offlineEntryMeta,
  terminalPlace,
  tileLetter,
} from "./inbox-view.ts";

const NOW = Date.parse("2026-11-25T12:00:00Z");

function entry(over: Partial<InboxEntry> = {}): InboxEntry {
  return {
    reference: { environmentId: "mac", coreId: "core", terminalId: "t1" },
    group: "attention",
    state: "needs_you",
    title: "SIGO-13 收尾",
    agent: null,
    kind: "permission",
    message: "要继续吗？",
    progress: null,
    since: NOW - 4 * 60_000,
    turn: 1,
    parent: null,
    cwd: "/Users/me/sigo",
    request: null,
    createdAt: 1,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...over,
  };
}

describe("Mobile Inbox row text (IOSInbox / AndroidInbox)", () => {
  test("elapsed covers 0s, sub-minute, minutes, hours, days, and omits when null", () => {
    expect(elapsed(NOW, NOW)).toBe("just now");
    expect(elapsed(NOW - 59_000, NOW)).toBe("just now");
    expect(elapsed(NOW - 60_000, NOW)).toBe("1 min");
    expect(elapsed(NOW - 4 * 60_000, NOW)).toBe("4 min");
    expect(elapsed(NOW - 3 * 3_600_000, NOW)).toBe("3 hr");
    expect(elapsed(NOW - 2 * 86_400_000, NOW)).toBe("2 days");
    expect(elapsed(NOW - 10_000, NOW)).toBe("just now");
    expect(elapsed(null, NOW)).toBe("");
  });

  test("kindLabel maps known kinds, preserves unknown kinds, maps error, and omits non-attention", () => {
    expect(kindLabel(entry())).toBe("Permission");
    expect(kindLabel(entry({ kind: "question" }))).toBe("Question");
    expect(kindLabel(entry({ kind: "confirm" }))).toBe("confirm");
    expect(kindLabel(entry({ kind: null }))).toBe("Waiting for reply");
    expect(kindLabel(entry({ state: "error", kind: null }))).toBe("Error");
    expect(kindLabel(entry({ state: "in_progress", group: "active" }))).toBeUndefined();
  });

  test("entryMeta joins folder, helper count, computer name, and offline status", () => {
    expect(entryMeta(entry(), 2, { name: "MacBook Pro", offline: false })).toBe(
      "sigo · 2 helpers · MacBook Pro",
    );
    expect(entryMeta(entry({ cwd: null, progress: 40 }), 0, { name: "vps", offline: true })).toBe(
      "40% · vps · Offline",
    );
  });

  test("offlineEntryMeta prefixes status label without appending a duplicate Offline suffix or trailing dot", () => {
    expect(offlineEntryMeta(entry(), 1, "vps-tokyo", "Needs you")).toBe(
      "Needs you · sigo · 1 helper · vps-tokyo",
    );
    expect(offlineEntryMeta(entry({ cwd: null, progress: null }), 0, undefined, "Idle")).toBe(
      "Idle",
    );
  });

  test("终端页副标题只取真实目录名；没有目录不伪造 Space", () => {
    expect(terminalPlace(entry(), "MacBook Pro")).toEqual({
      folder: "sigo",
      computer: "MacBook Pro",
    });
    expect(terminalPlace(entry({ cwd: null }), "MacBook Pro")).toBeUndefined();
  });

  test("行首字母取目录名首字符，没有目录用标题", () => {
    expect(tileLetter(entry())).toBe("S");
    expect(tileLetter(entry({ cwd: null, title: "审查 MR" }))).toBe("审");
  });
});

describe("核对成功后找回 Inbox 条目", () => {
  test("按终端引用命中条目或降级终端；找不到返回 undefined", () => {
    const inboxes = [
      {
        computer: { id: "mac", name: "MacBook Pro", online: true },
        connected: true,
        refused: undefined,
        inbox: {
          entries: [entry()],
          fallback: [
            {
              reference: { environmentId: "vps", coreId: "core", terminalId: "t9" },
              title: "metrics",
            },
          ],
        },
      },
    ];
    expect(inboxEntryForReference(inboxes, entry().reference)?.title).toBe("SIGO-13 收尾");
    expect(
      inboxFallbackForReference(inboxes, {
        environmentId: "vps",
        coreId: "core",
        terminalId: "t9",
      })?.title,
    ).toBe("metrics");
    expect(
      inboxEntryForReference(inboxes, { environmentId: "mac", coreId: "core", terminalId: "t2" }),
    ).toBeUndefined();
    expect(
      inboxFallbackForReference(inboxes, {
        environmentId: "mac",
        coreId: "core",
        terminalId: "t1",
      }),
    ).toBeUndefined();
  });
});

describe("多台电脑合并", () => {
  const mac = { id: "mac", name: "MacBook", online: true };
  const vps = { id: "vps", name: "vps-tokyo", online: true };

  test("没有已上报终端的电脑给出降级说明；筛选只看一台时只剩它的", () => {
    const inboxes = [
      {
        computer: mac,
        connected: true,
        refused: undefined,
        inbox: { entries: [entry()], fallback: null },
      },
      {
        computer: vps,
        connected: true,
        refused: undefined,
        inbox: {
          entries: [],
          fallback: [
            { reference: { environmentId: "vps", coreId: "core", terminalId: "t9" }, title: "zsh" },
          ],
        },
      },
    ];
    const all = accountInboxView(inboxes, { kind: "all" });
    expect(all.degraded.map(({ computer }) => computer.id)).toEqual(["vps"]);
    expect(all.sections[0]?.rows).toHaveLength(1);
    const onlyMac = accountInboxView(inboxes, { kind: "computer", id: "mac" });
    expect(onlyMac.degraded).toEqual([]);
    const onlyVps = accountInboxView(inboxes, { kind: "computer", id: "vps" });
    expect(onlyVps.sections.every(({ rows }) => rows.length === 0)).toBe(true);
  });

  test("after an answer, the next one that waits is on a computer that can be reached, and not muted", () => {
    const at = (environmentId: string, terminalId: string, over: Partial<InboxEntry> = {}) =>
      entry({
        reference: { environmentId, coreId: "core", terminalId },
        title: terminalId,
        ...over,
      });
    const muted = { read: false, snoozedUntil: null, remindedAt: null, muted: true };
    const inbox = (computer: typeof mac, ...entries: InboxEntry[]) => ({
      computer,
      connected: computer.online,
      refused: undefined,
      inbox: { entries, fallback: null },
    });
    const here = at("mac", "t1").reference;
    const inboxes = [
      inbox({ ...vps, online: false }, at("vps", "away")),
      inbox(mac, at("mac", "t1"), at("mac", "quiet", { mark: muted }), at("mac", "next")),
    ];
    expect(nextWaiting(inboxes, here)?.title).toBe("next");
    expect(nextWaiting([inbox(mac, at("mac", "t1"))], here)).toBeUndefined();
  });

  test("还没收到首个快照的在线电脑计入加载中；离线的不计", () => {
    const view = accountInboxView(
      [
        { computer: mac, connected: false, refused: undefined, inbox: undefined },
        {
          computer: { ...vps, online: false },
          connected: false,
          refused: undefined,
          inbox: undefined,
        },
      ],
      { kind: "all" },
    );
    expect(view.loading).toBe(1);
  });

  test("connectionMessage reports verifiable last online or disconnect time and missing snapshot", () => {
    const offline = {
      computer: { ...vps, online: false },
      connected: false,
      refused: undefined,
      inbox: undefined,
    };
    expect(connectionMessage(offline, NOW)).toBe(
      "No previous Inbox state available. Inbox updates automatically once reconnected.",
    );
    expect(
      connectionMessage(
        {
          ...offline,
          computer: { ...offline.computer, lastSeenAt: new Date(NOW) },
        },
        NOW,
      ),
    ).toContain("Last online just now.");
    expect(
      connectionMessage(
        {
          ...offline,
          computer: { ...offline.computer, lastSeenAt: new Date(NOW - 59_000) },
        },
        NOW,
      ),
    ).toContain("Last online just now.");
    expect(
      connectionMessage(
        {
          ...offline,
          computer: { ...offline.computer, lastSeenAt: new Date(NOW - 180_000) },
        },
        NOW,
      ),
    ).toContain("Last online 3 min ago.");
    expect(
      connectionMessage(
        {
          ...offline,
          computer: { ...offline.computer, lastSeenAt: new Date(NOW - 2 * 3_600_000) },
        },
        NOW,
      ),
    ).toContain("Last online 2 hr ago.");
    expect(
      connectionMessage(
        {
          ...offline,
          computer: vps,
          failure: { disconnectedAt: NOW - 15_000 },
        },
        NOW,
      ),
    ).toContain("Disconnected just now.");
    expect(
      connectionMessage(
        {
          ...offline,
          computer: vps,
          failure: { disconnectedAt: NOW - 300_000 },
        },
        NOW,
      ),
    ).toContain("Disconnected 5 min ago.");
  });

  test("筛选的电脑移出账号后回到全部", () => {
    const inboxes = [{ computer: mac, connected: true, refused: undefined, inbox: undefined }];
    expect(effectiveFilter({ kind: "computer", id: "vps" }, inboxes)).toEqual({ kind: "all" });
    expect(effectiveFilter({ kind: "computer", id: "mac" }, inboxes)).toEqual({
      kind: "computer",
      id: "mac",
    });
  });

  test("接力：取筛选范围内最近离开的在线电脑；离线电脑的不显示", () => {
    const handoff = (environmentId: string, leftAt: number) => ({
      reference: { environmentId, coreId: "core", terminalId: "t7" },
      title: `${environmentId} 终端`,
      leftAt,
      expiresAt: leftAt + 2 * 3_600_000,
    });
    const inboxes = [
      {
        computer: mac,
        connected: true,
        refused: undefined,
        inbox: { entries: [], fallback: null, handoff: handoff("mac", NOW - 60_000) },
      },
      {
        computer: vps,
        connected: true,
        refused: undefined,
        inbox: { entries: [], fallback: null, handoff: handoff("vps", NOW - 120_000) },
      },
    ];
    const all = accountInboxView(inboxes, { kind: "all" });
    expect(all.handoff?.computer.name).toBe("MacBook");
    expect(all.handoff?.handoff.title).toBe("mac 终端");
    expect(accountInboxView(inboxes, { kind: "computer", id: "vps" }).handoff?.computer.id).toBe(
      "vps",
    );
    const macOffline = [{ ...inboxes[0]!, connected: false }, inboxes[1]!];
    expect(accountInboxView(macOffline, { kind: "all" }).handoff?.computer.id).toBe("vps");
    expect(
      accountInboxView([{ ...inboxes[0]!, inbox: { entries: [], fallback: null } }], {
        kind: "all",
      }).handoff,
    ).toBeUndefined();
  });
});
