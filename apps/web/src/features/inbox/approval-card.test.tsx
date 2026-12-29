import type { PendingApproval } from "@sigo/access/contract";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createSigoQueryClient } from "@sigo/state/react";
import type { OperationApproval } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { AccountInboxContext, type AccountInbox } from "./account-inbox.ts";
import { useApprovalCard } from "./approval-card.tsx";
import { accountInboxView, type AccountComputerInbox } from "./inbox-view.ts";
import { waitingThings } from "./waiting.ts";

const NOW = 1_000_000;
const terminal = { environmentId: "attic", coreId: "core-1", terminalId: "term-1" };

const operation: OperationApproval = {
  id: "0f0c9a56-6d9b-4a66-8b0f-1d8e6f6f3f10",
  origin: "Attic",
  agent: "Codex",
  terminal,
  action: "Stop the terminal",
  target: "Claude Code on Studio",
  createdAt: NOW - 60_000,
  expiresAt: NOW + 600_000,
  state: "pending",
};

const device: PendingApproval = {
  deviceId: "a".repeat(64),
  name: "iPad Air",
  kind: "tablet",
  code: "K7QM-2XFD",
  expiresAt: NOW + 500_000,
};

interface Attic {
  readonly connected: boolean;
  readonly approvals?: readonly OperationApproval[];
  /** Nothing at all until the computer has said which devices wait. */
  readonly devices?: readonly PendingApproval[];
  readonly trusted?: readonly string[];
}

const client = {
  target: { service: new URL("https://sigo.example"), environmentId: "attic", via: "relay" },
  connectedRpc: createFakeRpcClient(() => ({})),
} as unknown as EnvironmentClient;

function inboxOf({ connected, approvals = [], devices, trusted = [] }: Attic): AccountInbox {
  const inbox = {
    computer: { id: "attic", name: "Attic", online: connected, lastSeenAt: NOW },
    connected,
    inbox: { entries: [], approvals },
  } as unknown as AccountComputerInbox;
  const view = accountInboxView([inbox], new Set(["attic"]), NOW);
  const asking =
    connected && devices
      ? [{ environmentId: "attic", computer: "Attic", requests: devices, trusted }]
      : [];
  return {
    inboxes: [inbox],
    view,
    devices: asking,
    clientFor: () => client,
    waiting: waitingThings(
      {
        agents: view.waiting,
        approvals: view.approvals,
        devices: asking,
        asks: [],
        requests: [],
        mentions: [],
      },
      NOW,
    ),
    now: NOW,
    mark: () => undefined,
    decide: () => Promise.reject(new Error("not used")),
  };
}

/** Opens the card of the one thing that waits on the computer. */
function openCard(first: Attic) {
  const opened: { current?: ReturnType<typeof useApprovalCard>["open"] } = {};
  function Page() {
    const approval = useApprovalCard();
    opened.current = approval.open;
    return approval.card;
  }
  const queries = createSigoQueryClient();
  const page = (attic: Attic) => (
    <QueryClientProvider client={queries}>
      <AccountInboxContext value={inboxOf(attic)}>
        <Page />
      </AccountInboxContext>
    </QueryClientProvider>
  );
  const { rerender } = render(page(first));
  const [thing] = inboxOf(first).waiting;
  if (thing?.kind !== "device" && thing?.kind !== "operation") throw new Error("Nothing to open.");
  act(() => opened.current?.(thing));
  return (attic: Attic) => rerender(page(attic));
}

const CANNOT = "Attic is not connected. You can answer when it is connected again.";

test("an operation keeps its question while its computer is not connected, and ends when the computer says so", () => {
  const computer = openCard({ connected: true, approvals: [operation] });
  expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();

  computer({ connected: false, approvals: [operation] });
  expect(screen.getByRole("dialog")).toHaveTextContent(CANNOT);
  expect(screen.getByRole("dialog")).toHaveTextContent("Approval required");
  expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Decline" })).toBeDisabled();

  computer({ connected: true, approvals: [operation] });
  expect(screen.getByRole("dialog")).not.toHaveTextContent(CANNOT);
  expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();

  computer({ connected: true });
  expect(screen.getByRole("dialog")).toHaveTextContent("Unavailable");
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

test("a new device keeps its question until a connected computer has said that it no longer waits", () => {
  const computer = openCard({ connected: true, devices: [device] });
  computer({ connected: false });
  expect(screen.getByRole("dialog")).toHaveTextContent(CANNOT);
  expect(screen.getByRole("dialog")).toHaveTextContent("K7QM-2XFD");
  expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Deny" })).toBeDisabled();

  // It is back, and has not said yet which devices wait.
  computer({ connected: true });
  expect(screen.getByRole("dialog")).toHaveTextContent("K7QM-2XFD");
  expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();

  computer({ connected: true, devices: [] });
  expect(screen.getByRole("status")).toHaveTextContent("No longer waiting for approval");
});

test("a device that was approved elsewhere says so, also after its computer goes away", () => {
  const computer = openCard({ connected: true, devices: [device] });
  computer({ connected: true, devices: [], trusted: [device.deviceId] });
  expect(screen.getByRole("status")).toHaveTextContent("iPad AirApproved");
  computer({ connected: false });
  expect(screen.getByRole("status")).toHaveTextContent("iPad AirApproved");
});

test("how it ended stays when the computer goes away afterwards", () => {
  const computer = openCard({ connected: true, approvals: [operation] });
  computer({
    connected: true,
    approvals: [{ ...operation, state: "declined", decidedBy: "iPhone" }],
  });
  expect(screen.getByRole("status")).toHaveTextContent("Declined on iPhone");
  computer({ connected: false });
  expect(screen.getByRole("status")).toHaveTextContent("Declined on iPhone");
  expect(screen.getByRole("dialog")).not.toHaveTextContent(CANNOT);
});
