import { HTTPError } from "ky";
import { describe, expect, test } from "vitest";

import type { ClosedEntry } from "./closed-history.ts";
import { closedNoticeText } from "./closed-notice.tsx";
import { LayoutIntentUnsupported, LayoutWriteOutcomeUnknown } from "./layout-api.ts";
import { reopenedMessage, reopenFailure } from "./reopen-closed.ts";

const pane: ClosedEntry = {
  id: "00000000-0000-4000-8000-000000000001",
  environmentId: "env",
  coreId: "core",
  kind: "pane",
  name: "zsh",
  running: true,
  space: { id: "sp", tabs: [{ id: "tb", root: { id: "r", type: "row", children: [] } }] },
  paneId: "p",
  spaceIndex: 0,
  tabIndex: 0,
  sharedTerminals: [],
};
const tab: ClosedEntry = { ...pane, kind: "tab", name: "main" };
const file: ClosedEntry = { ...pane, name: "a.md", running: false };
const place = { spaceId: "sp", tabId: "tb", paneId: "p", moved: false, alreadyOpen: false };

function httpError(status: number) {
  return new HTTPError(
    new Response(null, { status }),
    new Request("http://localhost/"),
    {} as ConstructorParameters<typeof HTTPError>[2],
  );
}

test("the notice names one close and counts several", () => {
  expect(closedNoticeText([pane])).toBe('Closed "zsh", still running');
  expect(closedNoticeText([tab])).toBe('Closed tab "main", still running');
  expect(closedNoticeText([file])).toBe('Closed "a.md"');
  expect(closedNoticeText([pane, pane, file])).toBe("Closed 3 panes, still running");
  expect(closedNoticeText([pane, tab, pane])).toBe("Closed 2 panes and 1 tab, still running");
  expect(closedNoticeText([{ ...pane, name: "终".repeat(40) }])).toBe(
    `Closed "${"终".repeat(31)}…", still running`,
  );
});

describe("messages after a reopen", () => {
  test("an exact restore says nothing", () => {
    expect(reopenedMessage(pane, { restored: { ...place, exited: 0 } })).toBeUndefined();
  });

  test("a partial, moved, already open, or impossible restore says so", () => {
    expect(reopenedMessage(tab, { restored: { ...place, exited: 2 } })).toEqual({
      title: 'Reopened tab "main"',
      description: "2 ended terminals were left out.",
    });
    expect(reopenedMessage(pane, { restored: { ...place, moved: true, exited: 0 } })?.title).toBe(
      'Reopened "zsh" in a new tab',
    );
    expect(
      reopenedMessage(pane, { restored: { ...place, alreadyOpen: true, exited: 0 } })?.title,
    ).toBe("Already open");
    expect(reopenedMessage(pane, {})).toEqual({
      title: 'Could not reopen "zsh"',
      description: "Its program has ended.",
    });
  });

  test("keeps the close for another try unless it can never work", () => {
    const retry = (error: unknown) => reopenFailure(pane, error, "Studio").retry;
    expect(retry(new LayoutWriteOutcomeUnknown())).toBe(true);
    expect(retry(new Error("offline"))).toBe(true);
    expect(retry(httpError(503))).toBe(true);
    expect(retry(httpError(400))).toBe(false);
    expect(reopenFailure(pane, new LayoutIntentUnsupported(), "Studio")).toMatchObject({
      description: "Update Sigo on Studio to reopen it.",
      retry: true,
    });
  });
});
