import { AddDeviceCodeState } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import { AddPhoneButton, AddPhoneDialog } from "./desktop-add-phone.tsx";

function renderAddPhone({
  status,
  view = "dialog",
  waitForLogin,
}: {
  status: "waiting" | "connected";
  view?: "dialog" | "button";
  waitForLogin?: Promise<void>;
}) {
  const queryClient = createTestQueryClient();
  const expiresAt = Date.now() + 292_000;
  const environmentId = "01234567-89ab-4def-8123-456789abcdef";
  const cancelLogin = vi.fn(async (_token: string) => undefined);
  const cancelTicket = vi.fn();
  const issueLogin = vi.fn(async () => {
    await waitForLogin;
    return {
      service: "https://api.sigo.sh",
      account: "alex-chen",
      provider: "github" as const,
      token: "c".repeat(43),
      expiresAt,
    };
  });
  const host = {
    onAccountChange: () => () => undefined,
    account: async () => ({
      kind: "signed_in" as const,
      account: { name: "alex-chen", email: "alex@example.com" },
      provider: "github" as const,
      server: "api.sigo.sh",
      official: true,
      link: "linked" as const,
    }),
    addDeviceLogin: {
      issue: issueLogin,
      cancel: cancelLogin,
    },
    environments: async () => ({
      environments: [{ id: environmentId, name: "MacBook Pro" }],
    }),
  } as unknown as DesktopWorkbench;

  const client = {
    target: { via: "local", environmentId },
    rpc: createFakeRpcClient(({ method, input }) => {
      switch (method) {
        case "IssueAddDeviceCode":
          return {
            code: "a".repeat(43),
            environmentId,
            fingerprint: "b".repeat(43),
            environmentName: "MacBook Pro",
            expiresAtMs: expiresAt,
          };
        case "GetAddDeviceCodeStatus":
          return status === "connected"
            ? {
                state: AddDeviceCodeState.REDEEMED,
                deviceName: "iPhone 17 Pro",
                deviceKind: "phone",
              }
            : { state: AddDeviceCodeState.WAITING, expiresAtMs: expiresAt };
        case "CancelAddDeviceCode":
          cancelTicket(input);
          return {};
        default:
          throw new Error(`Unexpected RPC ${method}`);
      }
    }),
    connection: undefined,
    keyScope: "local",
  } as unknown as EnvironmentClient;

  const workbench: Workbench = {
    client,
    host: true,
    environmentId,
    local: true,
    localEnvironmentId: environmentId,
    service: undefined,
    relayAccount: undefined,
  };

  const onOpenChange = vi.fn();
  const rootRoute = createRootRouteWithContext<{ host?: DesktopWorkbench }>()({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext.Provider value={workbench}>
          {view === "button" ? (
            <AddPhoneButton />
          ) : (
            <AddPhoneDialog open onOpenChange={onOpenChange} />
          )}
        </WorkbenchContext.Provider>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { host },
  });

  const { unmount } = render(<RouterProvider router={router} />);
  return { onOpenChange, unmount, issueLogin, cancelLogin, cancelTicket };
}

describe("AddPhoneDialog (DeskAddPhone)", () => {
  test("waiting state renders slotted header, built-in dialog close button, QR code, and waiting status", async () => {
    renderAddPhone({ status: "waiting" });

    const dialog = await screen.findByRole("dialog", { name: "Add phone" });
    expect(dialog.querySelector('header[data-slot="dialog-header"]')).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toHaveAttribute(
      "data-slot",
      "dialog-close",
    );
    expect(await screen.findByRole("img", { name: "QR code for adding a phone" })).toBeVisible();
    expect(screen.getByText("Waiting for phone scan…")).toBeVisible();
  });

  test("AddPhoneButton uses accent variant to match DeskDevices", async () => {
    renderAddPhone({ status: "waiting", view: "button" });

    const button = await screen.findByRole("button", { name: "Add phone…" });
    expect(button).toHaveAttribute("data-variant", "accent");
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
  });

  test("connected state places secondary Add another before accent Done", async () => {
    renderAddPhone({ status: "connected" });

    expect(await screen.findByRole("status")).toHaveTextContent("iPhone 17 Pro connected");
    const addAnother = screen.getByRole("button", { name: "Add another" });
    const done = screen.getByRole("button", { name: "Done" });
    expect(addAnother).toHaveAttribute("data-variant", "secondary");
    expect(done).toHaveAttribute("data-variant", "accent");
    expect(
      Boolean(addAnother.compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
  });
});

test("closing during issuance cancels both late one-use credentials", async () => {
  let releaseLogin: () => void = () => undefined;
  const login = new Promise<void>((resolve) => {
    releaseLogin = resolve;
  });
  const view = renderAddPhone({ status: "waiting", waitForLogin: login });

  await waitFor(() => expect(view.issueLogin).toHaveBeenCalledTimes(1));
  view.unmount();
  releaseLogin();
  await waitFor(() => {
    expect(view.cancelLogin).toHaveBeenCalledExactlyOnceWith("c".repeat(43));
    expect(view.cancelTicket).toHaveBeenCalledExactlyOnceWith({ code: "a".repeat(43) });
  });
});
