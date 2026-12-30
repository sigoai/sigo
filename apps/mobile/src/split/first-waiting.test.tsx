import type { InboxEntry } from "@sigo/terminals/contract";
import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { accountInboxesStore } from "../inbox/account-inboxes-store.ts";
import { firstWaiting, useOpenFirstWaiting } from "./first-waiting.ts";

vi.mock("../terminal-next.tsx", async () => ({
  waitingBesides: (inboxes: readonly ComputerInbox[]) =>
    inboxes
      .flatMap(({ inbox }) => inbox?.entries ?? [])
      .filter(({ state }) => state === "needs_you"),
}));

const asks = { state: "needs_you", title: "asks" } as InboxEntry;
const works = { state: "in_progress", title: "works" } as InboxEntry;

function computer(entries?: readonly InboxEntry[], online = true): ComputerInbox {
  return {
    computer: { id: "mac", name: "MacBook Pro", online },
    connected: online && entries !== undefined,
    refused: undefined,
    inbox: entries && { entries: [...entries], fallback: null },
  };
}

describe("who waits first", () => {
  test("an agent that needs you, and nobody when no one does", () => {
    expect(firstWaiting([computer([works, asks])])).toBe(asks);
    expect(firstWaiting([computer([works])])).toBeNull();
  });

  test("is open until every computer has answered or is offline", () => {
    expect(firstWaiting([])).toBeUndefined();
    expect(firstWaiting([computer([works]), computer()])).toBeUndefined();
    expect(firstWaiting([computer([works]), computer(undefined, false)])).toBeNull();
  });
});

describe("what a wide screen opens when it starts", () => {
  beforeEach(() => accountInboxesStore.setState([], true));

  function Probe({
    split = true,
    hasDetail = false,
    open,
  }: {
    readonly split?: boolean;
    readonly hasDetail?: boolean;
    readonly open: (entry: InboxEntry) => void;
  }) {
    useOpenFirstWaiting(split, hasDetail, open);
    return null;
  }
  const show = (probe: ReactElement) => act(() => createRoot().render(probe));
  const arrive = (...inboxes: ComputerInbox[]) =>
    act(() => accountInboxesStore.setState(inboxes, true));

  test("the first one, once", () => {
    const open = vi.fn();
    show(<Probe open={open} />);
    arrive(computer());
    expect(open).not.toHaveBeenCalled();
    arrive(computer([asks]));
    arrive(computer([asks, works]));
    expect(open).toHaveBeenCalledExactlyOnceWith(asks);
  });

  test("nothing later when nobody waited, or when the person was first", () => {
    const open = vi.fn();
    show(<Probe open={open} />);
    arrive(computer([works]));
    arrive(computer([asks]));
    show(<Probe open={open} hasDetail />);
    expect(open).not.toHaveBeenCalled();
  });

  test("nothing on a phone", () => {
    const open = vi.fn();
    show(<Probe open={open} split={false} />);
    arrive(computer([asks]));
    expect(open).not.toHaveBeenCalled();
  });
});
