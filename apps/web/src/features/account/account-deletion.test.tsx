import { createTestQueryClient } from "@sigo/state/testing";
import type {
  Workspace,
  WorkspaceMember,
  WorkspaceOwnershipTransfer,
} from "@sigo/workspaces/contract";
import { createWorkspacesApi } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { DeleteAccountMenu } from "./account-deletion.tsx";

const navigateMock = vi.fn();

vi.mock("@tanstack/react-router", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

const SERVICE = new URL("https://service.test");
const OCT = Date.UTC(2026, 9, 3);
const NOV = Date.UTC(2026, 10, 12);

const MULTI_WORKSPACE: Workspace = {
  id: "workspace-pay",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
  color: "tile-1",
  version: 1,
  role: "owner",
  memberCount: 3,
  membersCanInvite: true,
  canInvite: true,
  createdAt: OCT,
  updatedAt: OCT,
};

const SOLO_WORKSPACE: Workspace = {
  id: "workspace-solo",
  name: "Notes",
  key: "NOTE",
  address: "note",
  formerAddresses: [],
  color: "tile-2",
  version: 1,
  role: "owner",
  memberCount: 1,
  membersCanInvite: true,
  canInvite: true,
  createdAt: OCT,
  updatedAt: OCT,
};

const MEMBER_WORKSPACE: Workspace = {
  id: "workspace-other",
  name: "Design",
  key: "DES",
  address: "des",
  formerAddresses: [],
  color: "tile-3",
  version: 1,
  role: "member",
  memberCount: 4,
  membersCanInvite: true,
  canInvite: true,
  createdAt: OCT,
  updatedAt: OCT,
};

const PAY_MEMBERS: readonly WorkspaceMember[] = [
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
    accountId: "sam",
    name: "Sam",
    email: "sam@example.com",
    role: "guest",
    via: "invitation",
    joinedAt: NOV,
    you: false,
  },
];

function renderWithQuery(ui: ReactNode) {
  const client = createTestQueryClient();
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

afterEach(() => {
  navigateMock.mockReset();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("DeleteAccountMenu", () => {
  test("blocks deletion when owning multi-member Workspaces, shows transfer/delete actions and pending transfer guidance, and unblocks after resolving", async () => {
    const user = userEvent.setup();
    let workspaces: Workspace[] = [MULTI_WORKSPACE, SOLO_WORKSPACE, MEMBER_WORKSPACE];
    let pendingTransfer: WorkspaceOwnershipTransfer | null = null;
    let accountDeleted = false;

    localStorage.setItem(`sigo-account:${SERVICE.origin}`, "session-token");

    vi.stubGlobal("fetch", (input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const method = (typeof input === "string" ? init?.method : input.method) ?? "GET";
      if (method === "POST" && url === `${SERVICE.origin}/api/auth/delete-user`) {
        accountDeleted = true;
        return Promise.resolve(Response.json({ success: true }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    const workspacesApi = createWorkspacesApi({
      origin: SERVICE.origin,
      fetch: (request) => {
        const path = new URL(request.url).pathname;
        if (request.method === "GET" && path === "/v1/workspaces") {
          return Promise.resolve(Response.json(workspaces));
        }
        if (request.method === "GET" && path === `/v1/workspaces/${MULTI_WORKSPACE.id}/transfer`) {
          return Promise.resolve(Response.json(pendingTransfer));
        }
        if (request.method === "GET" && path === `/v1/workspaces/${MULTI_WORKSPACE.id}/members`) {
          return Promise.resolve(Response.json(PAY_MEMBERS));
        }
        if (request.method === "POST" && path === `/v1/workspaces/${MULTI_WORKSPACE.id}/transfer`) {
          pendingTransfer = {
            id: "tr-1",
            workspaceId: MULTI_WORKSPACE.id,
            fromAccountId: "leen",
            fromName: "Leen",
            toAccountId: "mei",
            toName: "Mei",
            createdAt: NOV,
          };
          return Promise.resolve(Response.json(pendingTransfer, { status: 201 }));
        }
        if (
          request.method === "POST" &&
          path === `/v1/workspaces/${MULTI_WORKSPACE.id}/transfer/cancel`
        ) {
          pendingTransfer = null;
          return Promise.resolve(Response.json({ canceled: true }));
        }
        if (request.method === "DELETE" && path === `/v1/workspaces/${MULTI_WORKSPACE.id}`) {
          workspaces = workspaces.filter((item) => item.id !== MULTI_WORKSPACE.id);
          return Promise.resolve(
            Response.json({
              id: MULTI_WORKSPACE.id,
              name: MULTI_WORKSPACE.name,
              key: MULTI_WORKSPACE.key,
              color: MULTI_WORKSPACE.color,
              memberCount: MULTI_WORKSPACE.memberCount,
              deletedAt: NOV,
              restoreUntil: NOV + 7 * 24 * 60 * 60 * 1000,
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });

    renderWithQuery(
      <DeleteAccountMenu
        service={SERVICE}
        name="Leen"
        environments={1}
        workspacesApi={workspacesApi}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete account…" }));

    const dialog = screen.getByRole("alertdialog", { name: "Delete account Leen?" });
    const list = await within(dialog).findByRole("list", { name: "Workspaces to resolve" });
    expect(within(list).getByText("Payments")).toBeVisible();
    expect(within(list).getByText("3 members")).toBeVisible();
    // Solo Workspaces and Workspaces owned by others are not listed as blockers.
    expect(within(list).queryByText("Notes")).toBeNull();
    expect(within(list).queryByText("Design")).toBeNull();

    const deleteAccountButton = within(dialog).getByRole("button", { name: "Delete account" });
    expect(deleteAccountButton).toBeDisabled();

    // Initiate ownership transfer via SIGO-591 dialog.
    await user.click(within(list).getByRole("button", { name: "Transfer Payments" }));
    const transferDialog = await screen.findByRole("dialog", { name: "Transfer Payments" });
    await user.click(within(transferDialog).getByRole("button", { name: "Send request" }));
    await screen.findByRole("heading", { name: "Waiting for Mei" });
    await user.click(screen.getByRole("button", { name: "Done" }));

    // Account deletion dialog shows pending transfer guidance and Cancel transfer action.
    await waitFor(() => {
      expect(within(list).getByText(/Waiting for Mei to accept/)).toBeVisible();
    });
    expect(
      within(list).getByText(/Wait for Mei to accept this transfer, or cancel/i),
    ).toBeVisible();
    expect(deleteAccountButton).toBeDisabled();

    // Cancel pending transfer restores Transfer and Delete actions.
    await user.click(within(list).getByRole("button", { name: "Cancel transfer" }));
    await waitFor(() => {
      expect(within(list).getByRole("button", { name: "Delete Payments" })).toBeVisible();
    });

    // Delete the Workspace (7-day soft-delete), unblocking account deletion.
    await user.click(within(list).getByRole("button", { name: "Delete Payments" }));
    const deleteWorkspaceDialog = await screen.findByRole("alertdialog", {
      name: "Delete Payments?",
    });
    await user.click(
      within(deleteWorkspaceDialog).getByRole("button", { name: "Delete Workspace" }),
    );

    await waitFor(() => {
      expect(within(dialog).queryByRole("list", { name: "Workspaces to resolve" })).toBeNull();
    });
    expect(
      within(dialog).getByText(/Your 1 solo Workspace will also be permanently deleted/),
    ).toBeVisible();
    expect(deleteAccountButton).toBeEnabled();

    await user.click(deleteAccountButton);
    await waitFor(() => {
      expect(accountDeleted).toBe(true);
    });
  });

  test("shows server rejection guidance and refreshes Workspaces when a multi-member Workspace races deletion", async () => {
    const user = userEvent.setup();
    let workspaces: Workspace[] = [];

    localStorage.setItem(`sigo-account:${SERVICE.origin}`, "session-token");

    vi.stubGlobal("fetch", (input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const method = (typeof input === "string" ? init?.method : input.method) ?? "GET";
      if (method === "POST" && url === `${SERVICE.origin}/api/auth/delete-user`) {
        workspaces = [MULTI_WORKSPACE];
        return Promise.resolve(
          Response.json(
            {
              code: "OWNED_WORKSPACES_REQUIRE_ACTION",
              message: "Transfer or delete multi-member Workspaces first.",
              workspaces: [
                {
                  id: MULTI_WORKSPACE.id,
                  name: MULTI_WORKSPACE.name,
                  key: MULTI_WORKSPACE.key,
                  color: MULTI_WORKSPACE.color,
                  version: MULTI_WORKSPACE.version,
                  memberCount: MULTI_WORKSPACE.memberCount,
                  pendingTransfer: null,
                },
              ],
            },
            { status: 409 },
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    const workspacesApi = createWorkspacesApi({
      origin: SERVICE.origin,
      fetch: (request) => {
        const path = new URL(request.url).pathname;
        if (request.method === "GET" && path === "/v1/workspaces") {
          return Promise.resolve(Response.json(workspaces));
        }
        if (request.method === "GET" && path === `/v1/workspaces/${MULTI_WORKSPACE.id}/transfer`) {
          return Promise.resolve(Response.json(null));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });

    renderWithQuery(
      <DeleteAccountMenu
        service={SERVICE}
        name="Leen"
        environments={0}
        workspacesApi={workspacesApi}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete account…" }));
    const dialog = screen.getByRole("alertdialog", { name: "Delete account Leen?" });
    const deleteAccountButton = within(dialog).getByRole("button", { name: "Delete account" });
    await waitFor(() => {
      expect(deleteAccountButton).toBeEnabled();
    });

    await user.click(deleteAccountButton);

    await waitFor(() => {
      expect(within(dialog).getByRole("list", { name: "Workspaces to resolve" })).toBeVisible();
    });
    expect(within(dialog).getByText("Payments")).toBeVisible();
    expect(deleteAccountButton).toBeDisabled();
  });
});
