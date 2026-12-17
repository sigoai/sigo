import type { LayoutNode } from "@sigo/layout/contract";
import type { InboxEntry, TerminalDirectory } from "@sigo/terminals/contract";
import { describe, expect, it } from "vitest";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import {
  buildPaneStatusLookup,
  compactElapsed,
  countLayoutPanes,
  describeLayoutPane,
  nextSplitTarget,
  nodeWeight,
  paneFooterText,
  tabUrgencyStatus,
} from "./pane-geometry.ts";

function inboxEntry(
  address: string,
  group: InboxEntry["group"],
  extra: Partial<InboxEntry> = {},
): InboxEntry {
  return {
    reference: { environmentId: "env-1", coreId: "core-1", terminalId: address },
    createdAt: 1,
    group,
    state: group === "attention" ? "needs_you" : group === "active" ? "in_progress" : "idle",
    title: address,
    agent: "claude",
    kind: null,
    message: null,
    progress: null,
    since: null,
    turn: 1,
    parent: null,
    cwd: "/Users/me/sigo",
    request: null,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...extra,
  };
}

const sampleTree: LayoutNode = {
  id: "row-1",
  type: "row",
  children: [
    { id: "p-1", type: "block", size: { weight: 1.4 }, content: { terminal: "t1" } },
    {
      id: "col-1",
      type: "column",
      size: { weight: 1 },
      children: [
        { id: "p-2", type: "block", content: { terminal: "t2" } },
        { id: "p-3", type: "block", content: { terminal: "t3" } },
      ],
    },
  ],
};

describe("pane-geometry", () => {
  it("computes highest-urgency status across a split tree", () => {
    const inboxes: ComputerInbox[] = [
      {
        computer: { id: "env-1", name: "MacBook Pro", online: true },
        connected: true,
        refused: undefined,
        inbox: {
          entries: [
            inboxEntry("t2", "done"),
            inboxEntry("t3", "active"),
            inboxEntry("t1", "attention"),
          ],
          fallback: null,
        },
      },
    ];
    const lookup = buildPaneStatusLookup(inboxes);
    expect(tabUrgencyStatus(sampleTree, "env-1", "core-1", lookup)).toBe("attention");
    expect(countLayoutPanes(sampleTree)).toBe(3);
    expect(nodeWeight(sampleTree.children![0]!)).toBe(1.4);
    expect(nodeWeight({ id: "x", type: "block" })).toBe(1);
  });

  it("formats compact elapsed durations and pane footers", () => {
    const now = 10_000_000;
    expect(compactElapsed(now - 30_000, now)).toBe("");
    expect(compactElapsed(now - 4 * 60_000, now)).toBe("4m");
    expect(compactElapsed(now - 2 * 3_600_000, now)).toBe("2h");
    expect(compactElapsed(now - 3 * 86_400_000, now)).toBe("3d");

    expect(
      paneFooterText(inboxEntry("t1", "attention", { since: now - 4 * 60_000 }), true, now),
    ).toBe("Waiting for reply · 4m");
    expect(paneFooterText(inboxEntry("t1", "active", { since: now - 6 * 60_000 }), true, now)).toBe(
      "In progress · 6m",
    );
    expect(paneFooterText(undefined, false, now)).toBe("Exited");
  });

  it("picks right split for single pane and down split for existing row", () => {
    expect(nextSplitTarget({ id: "solo", type: "block", content: { terminal: "t1" } })).toEqual({
      paneId: "solo",
      terminal: "t1",
      direction: "right",
    });
    expect(nextSplitTarget(sampleTree)).toEqual({
      paneId: "p-3",
      terminal: "t3",
      direction: "down",
    });
  });

  it("projects each pane name independently and restores its terminal title when cleared", () => {
    const directory: TerminalDirectory = {
      environmentId: "env-1",
      name: "MacBook Pro",
      cores: [
        {
          coreId: "core-1",
          name: "default",
          terminals: [{ terminalId: "t1", name: null, title: "Live title", state: "live" }],
        },
      ],
    };
    const lookup = buildPaneStatusLookup([]);
    const titles = ["Review", "构建与交付检查 🛠️🚀".repeat(4), null, "   "];
    const panes = titles.map((title, index) =>
      describeLayoutPane(
        { id: `p-${index}`, type: "block", title, content: { terminal: "t1" } },
        directory,
        "env-1",
        "core-1",
        lookup,
        {},
        0,
      ),
    );

    expect(panes.map(({ title }) => title)).toEqual([
      "Review",
      "构建与交付检查 🛠️🚀".repeat(4),
      "Live title",
      "Live title",
    ]);
    expect(panes.map(({ reference }) => reference?.terminalId)).toEqual(["t1", "t1", "t1", "t1"]);
  });

  it("describes terminal panes with live previews, fallback messages, and file placeholders", () => {
    const now = 10_000_000;
    const directory: TerminalDirectory = {
      environmentId: "env-1",
      name: "MacBook Pro",
      cores: [
        {
          coreId: "core-1",
          name: "default",
          terminals: [
            { terminalId: "t1", name: "claude", title: "claude", state: "live", cwd: "/w/sigo" },
            { terminalId: "t2", name: "zsh", title: "zsh", state: "finished", cwd: "/w/sigo" },
          ],
        },
      ],
    };
    const lookup = buildPaneStatusLookup([
      {
        computer: { id: "env-1", name: "MacBook Pro", online: true },
        connected: true,
        refused: undefined,
        inbox: {
          entries: [
            inboxEntry("t1", "attention", { message: "Allow write?", since: now - 2 * 60_000 }),
          ],
          fallback: null,
        },
      },
    ]);

    const live = describeLayoutPane(
      { id: "p-1", type: "block", content: { terminal: "t1" } },
      directory,
      "env-1",
      "core-1",
      lookup,
      { "core-1:t1": "live screen output" },
      now,
    );
    expect(live).toMatchObject({
      kind: "terminal",
      title: "claude",
      status: "attention",
      live: true,
      preview: "live screen output",
      footer: "Waiting for reply · 2m",
    });

    const fallback = describeLayoutPane(
      { id: "p-1", type: "block", content: { terminal: "t1" } },
      directory,
      "env-1",
      "core-1",
      lookup,
      {},
      now,
    );
    expect(fallback.preview).toBe("Allow write?");

    const filePane = describeLayoutPane(
      { id: "f-1", type: "block", content: { file: { path: "/Users/me/sigo/README.md" } } },
      directory,
      "env-1",
      "core-1",
      lookup,
      {},
      now,
    );
    expect(filePane).toMatchObject({
      kind: "file",
      title: "README.md",
      live: false,
      footer: "File pane · View on computer",
    });
  });
});
