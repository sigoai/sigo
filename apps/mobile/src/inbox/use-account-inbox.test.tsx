import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { buildPaneStatusLookup } from "../account/pane-geometry.ts";
import type { AccountComputer } from "./account-inbox-feed.ts";
import { accountInboxesStore } from "./account-inboxes-store.ts";
import { useAccountInbox } from "./use-account-inbox.ts";

vi.mock("../account/computer-screen.tsx", () => ({ refusalMessages: {} }));
vi.mock("../environment-api.ts", () => ({ subscribeInbox: vi.fn() }));
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: vi.fn() }));
vi.mock("../push-notifications.ts", () => ({ clearStalePresented: vi.fn() }));
vi.mock("../security/access-scopes.ts", () => ({ createMobileInboxSnapshotCache: vi.fn() }));

const SERVICE = new URL("https://sigo.example");
const COMPUTER = { id: "mac", name: "Mac", online: false };

function Probe({ computers }: { computers: readonly AccountComputer[] }) {
  useAccountInbox(SERVICE, computers, false);
  return null;
}

it("mirrors iterable Inbox snapshots for Spaces and clears them on unmount", () => {
  const renderer = createRoot();
  act(() => renderer.render(<Probe computers={[]} />));
  const empty = accountInboxesStore.getState();
  act(() => renderer.render(<Probe computers={[COMPUTER]} />));
  const populated = accountInboxesStore.getState();
  act(() => renderer.unmount());

  expect(buildPaneStatusLookup(empty).statusOf("mac", "core", "t1")).toBe("idle");
  expect(populated.map(({ computer }) => computer)).toEqual([COMPUTER]);
  expect(accountInboxesStore.getState()).toEqual([]);
});
