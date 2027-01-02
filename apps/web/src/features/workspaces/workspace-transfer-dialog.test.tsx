import { createTestQueryClient } from "@sigo/state/testing";
import type {
  Workspace,
  WorkspaceInboxOwnershipTransferItem,
  WorkspaceMember,
  WorkspaceOwnershipTransfer,
} from "@sigo/workspaces/contract";
import { createWorkspacesApi } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { TransferOwnershipDialog, WaitingForTransferCard } from "./workspace-transfer-dialog.tsx";
import {
  ReceiveTransferDialog,
  TransferOutcomeDialog,
} from "./workspace-transfer-receive-dialog.tsx";

const ORIGIN = "https://service.test";
const OCT = Date.UTC(2026, 9, 3);
const NOV = Date.UTC(2026, 10, 12);

const WORKSPACE: Workspace = {
  id: "workspace-1",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
  color: "tile-1",
  version: 1,
  role: "owner",
  memberCount: 4,
  membersCanInvite: true,
  canInvite: true,
  createdAt: OCT,
  updatedAt: OCT,
};

const MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "leen",
    name: "Leen",
    email: "leen@example.com",
    role: "owner",
    via: "created",
    joinedAt: OCT,
    you: true,
  },
  {
    accountId: "mei",
    name: "Mei",
    email: "mei@example.com",
    role: "member",
    via: "invitation",
    joinedAt: OCT,
    you: false,
  },
  {
    accountId: "ken",
    name: "Ken",
    email: "ken@example.com",
    role: "member",
    via: "request",
    joinedAt: NOV,
    you: false,
  },
  {
    accountId: "sam",
    name: "Sam",
    email: "sam@studio.dev",
    role: "guest",
    via: "invitation",
    joinedAt: NOV,
    you: false,
  },
];

const TRANSFER_ITEM: WorkspaceInboxOwnershipTransferItem = {
  kind: "ownership_transfer",
  id: "tr-1",
  workspace: { id: WORKSPACE.id, name: "Payments", color: "tile-1" },
  fromName: "Leen",
  canOwn: true,
  ownedWorkspaceCount: 4,
  createdAt: NOV,
};

function renderWithQuery(ui: ReactNode) {
  const client = createTestQueryClient();
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("DeskWorkspaceTransfer dialogs", () => {
  it("lists Members as selectable radios, disables Guests with explanation, and transitions to Waiting on send", async () => {
    const pending: WorkspaceOwnershipTransfer = {
      id: "tr-1",
      workspaceId: WORKSPACE.id,
      fromAccountId: "leen",
      fromName: "Leen",
      toAccountId: "mei",
      toName: "Mei",
      createdAt: NOV,
    };
    let currentTransfer: WorkspaceOwnershipTransfer | null = null;
    const api = createWorkspacesApi({
      origin: ORIGIN,
      fetch: (request) => {
        if (
          request.method === "GET" &&
          request.url.endsWith(`/v1/workspaces/${WORKSPACE.id}/transfer`)
        ) {
          return Promise.resolve(Response.json(currentTransfer));
        }
        if (
          request.method === "POST" &&
          request.url.endsWith(`/v1/workspaces/${WORKSPACE.id}/transfer`)
        ) {
          currentTransfer = pending;
          return Promise.resolve(Response.json(pending, { status: 201 }));
        }
        return Promise.resolve(Response.error());
      },
    });

    renderWithQuery(
      <TransferOwnershipDialog
        api={api}
        workspace={WORKSPACE}
        members={MEMBERS}
        initialTargetAccountId="mei"
        open
        onOpenChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "Transfer Payments" })).toBeVisible();
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(radios[0]).toHaveTextContent("Ken");
    expect(radios[1]).toHaveTextContent("Mei");
    expect(radios[1]).toHaveAttribute("aria-checked", "true");
    expect(radios[2]).toHaveTextContent("Sam");
    expect(radios[2]).toHaveTextContent("Guest · Guests can’t become the Owner");
    expect(radios[2]).toHaveAttribute("aria-disabled", "true");

    // Clicking a disabled Guest does not select them.
    fireEvent.click(radios[2]!);
    expect(radios[1]).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByText(
        "Mei gets a request. Nothing changes until they accept, and nothing in the Workspace moves.",
      ),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Waiting for Mei" })).toBeVisible();
    });
    expect(
      screen.getByText("You asked Mei to take over Payments. Nothing changes until they accept."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel request" })).toBeVisible();
  });

  it("shows plan impact and accepts in ReceiveTransferDialog when canOwn is true", async () => {
    const onAccepted = vi.fn();
    const api = createWorkspacesApi({
      origin: ORIGIN,
      fetch: (request) => {
        if (
          request.method === "POST" &&
          request.url.endsWith(`/v1/workspaces/${WORKSPACE.id}/transfer/accept`)
        ) {
          return Promise.resolve(Response.json({ workspace: { ...WORKSPACE, role: "owner" } }));
        }
        return Promise.resolve(Response.error());
      },
    });

    renderWithQuery(
      <ReceiveTransferDialog
        api={api}
        item={TRANSFER_ITEM}
        open
        onOpenChange={vi.fn()}
        onAccepted={onAccepted}
        onUpgrade={vi.fn()}
        onStale={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "Become the Owner of Payments?" })).toBeVisible();
    expect(
      screen.getByText(
        "Leen wants to make you the Owner. Payments will run on your plan, and Leen stays on as a Member.",
      ),
    ).toBeVisible();
    expect(screen.getByText("Workspaces you own")).toBeVisible();
    expect(screen.getByText("4 → 5")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => {
      expect(onAccepted).toHaveBeenCalledOnce();
    });
  });

  it("shows Upgrade to accept when the recipient's plan cannot own another Workspace", () => {
    const onUpgrade = vi.fn();
    const api = createWorkspacesApi({
      origin: ORIGIN,
      fetch: () => Promise.resolve(Response.error()),
    });

    renderWithQuery(
      <ReceiveTransferDialog
        api={api}
        item={{ ...TRANSFER_ITEM, canOwn: false, ownedWorkspaceCount: 1 }}
        open
        onOpenChange={vi.fn()}
        onAccepted={vi.fn()}
        onUpgrade={onUpgrade}
        onStale={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "Payments doesn’t fit your plan" })).toBeVisible();
    expect(
      screen.getByText("You already own 1 Workspace, and Free owns 1. Upgrade first, or decline."),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to accept" }));
    expect(onUpgrade).toHaveBeenCalledOnce();
  });

  it("renders WaitingForTransferCard and TransferOutcomeDialog accepted/declined states", () => {
    const onCancel = vi.fn();
    const { rerender } = render(
      <WaitingForTransferCard
        workspaceName="Payments"
        transfer={{
          id: "tr-1",
          workspaceId: WORKSPACE.id,
          fromAccountId: "leen",
          fromName: "Leen",
          toAccountId: "mei",
          toName: "Mei",
          createdAt: NOV,
        }}
        canceling={false}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText("Waiting for Mei")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
    expect(onCancel).toHaveBeenCalledOnce();

    rerender(
      <TransferOutcomeDialog
        notification={{
          id: "n1",
          kind: "transfer_declined",
          workspace: { id: WORKSPACE.id, name: "Payments", color: "tile-1" },
          actorName: "Mei",
          createdAt: NOV,
        }}
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Mei declined" })).toBeVisible();
    expect(
      screen.getByText("You’re still the Owner of Payments. You can ask another member any time."),
    ).toBeVisible();

    rerender(
      <TransferOutcomeDialog
        notification={{
          id: "n2",
          kind: "transfer_accepted",
          workspace: { id: WORKSPACE.id, name: "Payments", color: "tile-1" },
          actorName: "Mei",
          createdAt: NOV,
        }}
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Mei is now the Owner of Payments" })).toBeVisible();
    expect(
      screen.getByText("Payments runs on Mei’s plan. You’re a Member and keep your access."),
    ).toBeVisible();
  });
});
