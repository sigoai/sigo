import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { createDesktopHost } from "../desktop-host/desktop-host.ts";
import { DesktopHostContext } from "../desktop-host/use-desktop-host.ts";
import { WorkspaceLarkSettings } from "./workspace-lark-settings.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("Desktop opens the Workspace's Lark settings in a browser and refreshes on return", async () => {
  const origin = "https://sigo.example.test";
  const host = createDesktopHost({
    host: "desktop",
    serviceOrigin: origin,
    send: vi.fn(),
    subscribe: () => () => {},
  });
  onTestFinished(() => host.dispose());
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const refresh = vi.fn();
  const callback = origin + "/api/auth/callback/lark";
  const props = {
    id: "payments",
    name: "Payments",
    transport: { origin, fetch: vi.fn() },
    refresh,
  };
  const client = createTestQueryClient();
  const view = (settings: React.ComponentProps<typeof WorkspaceLarkSettings>["settings"]) => (
    <DesktopHostContext value={host}>
      <QueryClientProvider client={client}>
        <WorkspaceLarkSettings {...props} settings={settings} />
      </QueryClientProvider>
    </DesktopHostContext>
  );
  const { rerender } = render(view({ callback, app: null, address: "payments" }));
  expect(screen.getByText(callback)).toBeVisible();
  expect(screen.queryByLabelText("App Secret")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Open in browser" }));
  expect(open).toHaveBeenCalledWith(
    "https://sigo.example.test/v1/lark/verify?workspaceId=payments&workspaceSettings=lark",
    "_blank",
    "noopener,noreferrer",
  );
  fireEvent.focus(window);
  expect(refresh).toHaveBeenCalledOnce();
  rerender(view({ callback, app: { company: "Acme", appId: "cli_example" }, address: "acme-pay" }));
  expect(screen.getByText("Acme")).toBeVisible();
  expect(screen.getByText("cli_example")).toBeVisible();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(props.transport.fetch).not.toHaveBeenCalled();
  cleanup();
  fireEvent.focus(window);
  expect(refresh).toHaveBeenCalledOnce();
});

async function confirmCompany(
  error?: "expired" | "identity_taken" | "sign_in_again",
  { autoJoin = true, joined = true } = {},
) {
  const user = userEvent.setup();
  const origin = "https://sigo.example.test";
  const callback = origin + "/api/auth/callback/lark";
  const launch = origin + "/v1/lark/authorize?launch=example";
  const attempt = crypto.randomUUID();
  const go = vi.fn();
  vi.spyOn(window, "open").mockReturnValue({
    document: {},
    location: { replace: go },
    close: vi.fn(),
  } as unknown as Window);
  const fetch = vi.fn(async (request: Request) => {
    if (request.method === "POST") return Response.json({ attempt, launch });
    if (request.method === "PUT") {
      return error
        ? Response.json(
            {
              code: "LARK_CONFLICT",
              defined: true,
              status: 409,
              message: "Lark conflict",
              data: error,
            },
            { status: 409 },
          )
        : Response.json({ saved: true, ...(autoJoin && { autoJoin: joined }) });
    }
    if (request.method === "DELETE") return Response.json({ cancelled: true });
    return Response.json({ status: "company", company: null, error: null });
  });
  const refresh = vi.fn();
  const client = createTestQueryClient();
  const view = (app: { appId: string; company: string } | null) => (
    <QueryClientProvider client={client}>
      <WorkspaceLarkSettings
        transport={{ origin, fetch }}
        id="payments"
        name="Payments"
        settings={{ callback, app, address: "payments" }}
        refresh={refresh}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(view(null));
  expect(screen.getByText(callback)).toBeVisible();
  await user.type(screen.getByLabelText("App ID"), "cli_example");
  const secret = screen.getByLabelText("App Secret");
  expect(secret).toHaveAttribute("type", "password");
  await user.type(secret, "test-secret");
  await user.click(screen.getByRole("button", { name: "Continue with Lark" }));
  await user.type(await screen.findByLabelText("Company name"), "Acme");
  expect(go).toHaveBeenCalledWith(launch);
  expect(screen.queryByLabelText("App Secret")).toBeNull();
  const joining = screen.getByRole("switch", { name: "Company members join automatically" });
  expect(joining).toBeChecked();
  expect(screen.getByText(/Anyone at Acme can join as a Member without approval/)).toBeVisible();
  if (!autoJoin) {
    await user.click(joining);
    await screen.findByText(/Acme members send an Access request/);
  }
  await user.click(screen.getByRole("button", { name: "Connect Acme" }));
  expect(await fetch.mock.calls.at(-1)?.[0].json()).toEqual({
    attempt,
    company: "Acme",
    ...(autoJoin && { autoJoin: true }),
  });
  return {
    user,
    refresh,
    connected: () => rerender(view({ appId: "cli_example", company: "Acme" })),
  };
}

test("The Owner confirms the name shown by Lark after the masked secret is cleared", async () => {
  const { refresh } = await confirmCompany();
  expect(refresh).toHaveBeenCalledOnce();
});

test.each([
  ["on", { autoJoin: true, joined: true }, 0],
  ["refused", { autoJoin: true, joined: false }, 1],
  ["not wanted", { autoJoin: false }, 0],
] as const)(
  "Connecting with automatic joining %s warns the Owner only when it stays off",
  async (_, choice, count) => {
    const { refresh, connected } = await confirmCompany(undefined, choice);
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    connected();
    expect(screen.queryAllByText(/automatic joining did not turn on/)).toHaveLength(count);
  },
);

test.each([
  ["expired", "expired"],
  ["identity_taken", "belongs to another Account"],
  ["sign_in_again", "Sign in to Sigo again"],
] as const)("The Owner can start again after confirmation returns %s", async (error, message) => {
  const { user, refresh } = await confirmCompany(error);
  const alert = await screen.findByRole("alert");
  expect(alert).toBeVisible();
  expect(alert).toHaveTextContent(message);
  expect(screen.queryByRole("button", { name: "Connect Acme" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Start again" }));
  expect(await screen.findByLabelText("App ID")).toBeVisible();
  expect(refresh).not.toHaveBeenCalled();
});

test("The Owner sees who relies on Lark before scheduling removal and can cancel", async () => {
  const user = userEvent.setup();
  const origin = "https://sigo.example.test";
  const connection = crypto.randomUUID();
  const removeAt = Date.now() + 7 * 86400000;
  let deadline: number | null = null;
  const changes: unknown[] = [];
  const fetch = vi.fn(async (request: Request) => {
    if (request.method === "POST") {
      changes.push(await request.json());
      deadline = deadline ? null : removeAt;
      return Response.json({ removeAt: deadline });
    }
    return Response.json({ connection, enabled: true, atRisk: 2, removeAt: deadline });
  });
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <WorkspaceLarkSettings
        transport={{ origin, fetch }}
        id="payments"
        name="Payments"
        settings={{
          callback: origin + "/api/auth/callback/lark",
          address: "payments",
          app: { company: "Acme", appId: "cli_example" },
        }}
        refresh={() => {}}
      />
    </QueryClientProvider>,
  );
  await user.click(await screen.findByRole("button", { name: "Remove Lark app..." }));
  expect(screen.getByText(/2 people have no other way to sign in/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Remove Lark app" }));
  await user.click(await screen.findByRole("button", { name: "Cancel removal" }));
  expect(await screen.findByRole("button", { name: "Remove Lark app..." })).toBeVisible();
  expect(changes).toEqual([
    { action: "remove", connection, atRisk: 2 },
    { action: "cancel", connection, removeAt },
  ]);
});
