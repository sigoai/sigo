import type { TerminalInbox } from "@sigo/terminals/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { buildPaneStatusLookup } from "../account/pane-geometry.ts";
import { subscribeInbox } from "../environment-api.ts";
import { ApprovalPending } from "../environment/join.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { fakeEnvironmentConnection } from "../test/environment-connection.ts";
import type { AccountComputer } from "./account-inbox-feed.ts";
import { accountInboxesStore } from "./account-inboxes-store.ts";
import { useAccountInbox } from "./use-account-inbox.ts";

vi.mock("../account/refusal-messages.ts", () => ({ refusalMessages: {} }));
vi.mock("../environment-api.ts", () => ({ subscribeInbox: vi.fn() }));
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: vi.fn() }));
vi.mock("../push-notifications.ts", () => ({ clearStalePresented: vi.fn(async () => undefined) }));
vi.mock("../security/offline-snapshot.ts", () => ({ mobileOfflineSnapshot: vi.fn() }));

const SERVICE = new URL("https://sigo.example");
const COMPUTER = { id: "mac", name: "Mac", online: false };

function Probe({
  computers,
  active = false,
}: {
  computers: readonly AccountComputer[];
  active?: boolean;
}) {
  useAccountInbox(SERVICE, computers, active);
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

it("follows the Inbox again once the computer approves this device", async () => {
  const listeners = new Set<() => void>();
  let approved = false;
  vi.mocked(relayConnectionFor).mockReturnValue(
    fakeEnvironmentConnection({
      observeLive(listener) {
        listeners.add(listener);
        if (approved) listener();
        return () => listeners.delete(listener);
      },
    }),
  );
  const inbox: TerminalInbox = { entries: [], fallback: [] };
  vi.mocked(subscribeInbox).mockImplementation(async function* (_connection, signal) {
    if (!approved) throw new ApprovalPending({ code: "ABCD-1234", expiresAt: 1_000 });
    yield inbox;
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  });
  const renderer = createRoot();
  const first = () => accountInboxesStore.getState()[0];
  const computers = [{ ...COMPUTER, online: true }];
  await act(async () => renderer.render(<Probe computers={computers} active />));
  await vi.waitFor(() =>
    expect(first()?.refused).toBe("This computer has to approve this phone first."),
  );

  // The app may be in the background when the computer approves.
  await act(async () => renderer.render(<Probe computers={computers} />));
  approved = true;
  await act(async () => {
    for (const listener of listeners) listener();
  });
  await act(async () => renderer.render(<Probe computers={computers} active />));

  await vi.waitFor(() =>
    expect(first()).toMatchObject({ connected: true, refused: undefined, inbox }),
  );
  expect(listeners.size).toBe(0);
  act(() => renderer.unmount());
});
