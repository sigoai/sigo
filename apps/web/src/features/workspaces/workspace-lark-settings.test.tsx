import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

import { WorkspaceLarkSettings } from "./workspace-lark-settings.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function confirmCompany(error?: "expired" | "identity_taken" | "sign_in_again") {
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
        : Response.json({ saved: true });
    }
    if (request.method === "DELETE") return Response.json({ cancelled: true });
    return Response.json({ status: "company", company: null, error: null });
  });
  const refresh = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <WorkspaceLarkSettings
        transport={{ origin, fetch }}
        id="payments"
        name="Payments"
        settings={{ callback, app: null }}
        refresh={refresh}
      />
    </QueryClientProvider>,
  );
  expect(screen.getByText(callback)).toBeVisible();
  await user.type(screen.getByLabelText("App ID"), "cli_example");
  const secret = screen.getByLabelText("App Secret");
  expect(secret).toHaveAttribute("type", "password");
  await user.type(secret, "test-secret");
  await user.click(screen.getByRole("button", { name: "Continue with Lark" }));
  await user.type(await screen.findByLabelText("Company name"), "Acme");
  expect(go).toHaveBeenCalledWith(launch);
  expect(screen.queryByLabelText("App Secret")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Connect Acme" }));
  expect(await fetch.mock.calls.at(-1)?.[0].json()).toEqual({ attempt, company: "Acme" });
  return { user, refresh };
}

test("The Owner confirms the name shown by Lark after the masked secret is cleared", async () => {
  const { refresh } = await confirmCompany();
  expect(refresh).toHaveBeenCalledOnce();
});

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
