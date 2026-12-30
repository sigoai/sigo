import type { InboxEntry } from "@sigo/terminals/contract";
import { describe, expect, test } from "vitest";

import { chatRow } from "../dev/gallery/chat-states.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";
import { lastWords, newestSentence, plainLine } from "./newest-sentence.ts";
import {
  noConnectionNote,
  reachOf,
  rowSpeaker,
  terminalsView,
  type SpaceOf,
  type TerminalSpace,
} from "./terminals-view.ts";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const MINUTE = 60_000;

function entry(
  terminalId: string,
  over: Partial<Omit<InboxEntry, "reference">> = {},
  environmentId = "mac",
): InboxEntry {
  return {
    reference: { environmentId, coreId: "core", terminalId },
    group: "active",
    state: "in_progress",
    title: terminalId,
    agent: "claude",
    kind: null,
    message: null,
    progress: null,
    since: NOW,
    turn: 1,
    parent: null,
    cwd: null,
    request: null,
    createdAt: 1,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...over,
  };
}

const waits = { group: "attention", state: "needs_you" } as const;

function computer(
  id: string,
  entries: InboxEntry[],
  over: { online?: boolean; connected?: boolean; failure?: ComputerInbox["failure"] } = {},
): ComputerInbox {
  const { online = true, connected = online, failure } = over;
  return {
    computer: { id, name: id, online, lastSeenAt: null },
    inbox: { entries, fallback: null },
    connected,
    refused: undefined,
    ...(failure && { failure }),
  };
}

const nowhere: SpaceOf = () => undefined;
const words = (view: ReturnType<typeof terminalsView>) =>
  view.sections.map(({ group, rows }) => [group, rows.map((row) => row.entry.title)]);

describe("terminalsView", () => {
  const mac = computer("mac", [
    entry("works"),
    entry("asks", { ...waits, since: NOW - 4 * MINUTE }),
    entry("rests", { group: "idle", state: "idle" }),
  ]);
  const away = computer("vps", [entry("far", {}, "vps")], { online: false });

  test("keeps the order of the desktop, leaves out empty groups and keeps an offline agent in its group", () => {
    expect(words(terminalsView([mac, away], nowhere, undefined))).toEqual([
      ["attention", ["asks"]],
      ["active", ["works", "far"]],
      ["idle", ["rests"]],
    ]);
  });

  test("shows what was put off apart, and nothing of a computer that refused this phone", () => {
    const later = { ...entry("later", waits).mark, snoozedUntil: NOW + MINUTE };
    const view = terminalsView(
      [
        computer("mac", [entry("later", { ...waits, mark: later })]),
        { ...computer("vps", [entry("hidden", {}, "vps")]), refused: "No" },
      ],
      nowhere,
      undefined,
    );
    expect(view.sections).toEqual([]);
    expect(view.later.map((row) => row.entry.title)).toEqual(["later"]);
  });

  test("narrows to one Space, where a helper goes with its agent", () => {
    const parent = entry("parent");
    const helper = entry("helper", { ...waits, parent: parent.reference, detached: true });
    const space: TerminalSpace = { key: "s", name: "sigo", index: 0, environmentId: "mac" };
    const spaceOf: SpaceOf = ({ title }) => (title === "parent" ? space : undefined);
    const inboxes = [computer("mac", [parent, helper, entry("other")])];
    const view = terminalsView(inboxes, spaceOf, "s");
    expect(words(view)).toEqual([["attention", ["parent"]]]);
    expect(view.sections[0]?.rows.map((row) => rowSpeaker(row).title)).toEqual(["helper"]);
  });
});

test("a computer that is still connecting is not offline", () => {
  expect(reachOf(computer("a", []))).toBe("live");
  expect(reachOf(computer("a", [], { connected: false }))).toBe("connecting");
  expect(reachOf(computer("a", [], { connected: false, failure: { disconnectedAt: 1 } }))).toBe(
    "away",
  );
  expect(reachOf(computer("a", [], { online: false }))).toBe("away");
});

test("the note without a connection says how old the page is", () => {
  expect(noConnectionNote(NOW - 2 * MINUTE, NOW)).toBe(
    "No connection. This is from 2 minutes ago.",
  );
  expect(noConnectionNote(NOW - 60 * MINUTE, NOW)).toBe("No connection. This is from 1 hour ago.");
  expect(noConnectionNote(null, NOW)).toBe("No connection.");
});

describe("the newest sentence", () => {
  test("takes the first line of Markdown that says something", () => {
    expect(
      plainLine("```ts\nconst a = 1;\n```\n---\n## Two **wrong** `Cmd+K` are fixed\n\nMore"),
    ).toBe("Two wrong Cmd+K are fixed");
    expect(plainLine("- [The report](https://example.com/a_b) is `snake_case`")).toBe(
      "The report is snake_case",
    );
    expect(plainLine("---\n\n")).toBe("");
  });

  test("says what the agent said last, never its tool calls", () => {
    const said = chatRow({ id: "1", kind: { case: "reply", value: { text: "All **41** gone" } } });
    const ran = chatRow({ id: "2", kind: { case: "steps", value: { line: "Ran 3 commands" } } });
    const asked = chatRow({ id: "3", kind: { case: "you", value: { text: "And the rest?" } } });
    expect(lastWords([said, ran])).toBe("All 41 gone");
    // The person's own words are not the agent's, and what came before them is over.
    expect(lastWords([said, asked, ran])).toBe("");

    const works = entry("a", { group: "active", message: "Bash: pnpm check" });
    expect(newestSentence(works, { rows: [said, ran] })).toBe("All 41 gone");
    expect(newestSentence(works, { rows: [asked, ran] })).toBe("Thinking");
    expect(newestSentence(works, undefined)).toBe("Thinking");
    expect(newestSentence(entry("a", { group: "done", message: "All done" }), undefined)).toBe(
      "All done",
    );
  });

  test("a new session says Ready", () => {
    const fresh = entry("a", { group: "idle", message: null });
    expect(newestSentence(fresh, { rows: [] })).toBe("Ready");
    // Nothing is claimed before the chat has answered.
    expect(newestSentence(fresh, undefined)).toBe("");
  });

  test("a question comes from the Inbox, and a lent terminal names its Bot", () => {
    const permission = { question: "Do you want to\nproceed?", command: "sudo x", options: [] };
    expect(newestSentence(entry("a", { ...waits, permission }), { rows: [] })).toBe(
      "Do you want to proceed? \u00b7 sudo x",
    );
    const loan = {
      botId: "b",
      botName: "Iris",
      avatar: { seed: 1, tone: 1 as const },
      answering: false,
    };
    expect(newestSentence(entry("a", { loan }), undefined)).toBe("Lent to Iris");
  });
});
