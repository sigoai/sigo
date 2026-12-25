import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { serveBots } from "../bots/testing/bots-rpc.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";

vi.mock("../environment/device-key.ts", async (original) => ({
  ...(await original<typeof import("../environment/device-key.ts")>()),
  deviceKeyEnvironments: vi.fn(async () => []),
}));

const SERVICE = "https://relay.example.com";
const MAC = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const VPS = "1b9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const ADA: AccountSession = {
  user: { id: "u1", name: "Ada", email: "ada@example.com" },
  session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
};

const computer = (id: string, name: string, online = true) => ({
  id,
  name,
  online,
  latencyMs: null,
  generation: 1,
  linkedAt: new Date("2026-12-01T00:00:00Z"),
  lastSeenAt: new Date("2026-12-24T00:00:00Z"),
});

function renderAt(path: string, environments = [computer(MAC, "Studio"), computer(VPS, "Attic")]) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountQueryKeys.session(SERVICE), ADA);
  queryClient.setQueryData(accountQueryKeys.environments(SERVICE), { quota: 3, environments });
  const history = createMemoryHistory({
    initialEntries: [`${path}?service=${encodeURIComponent(SERVICE)}`],
  });
  const router = createAppRouter({ queryClient }, history);
  render(<RouterProvider router={router} />);
  return router;
}

const unanswered = () => new Promise<Response>(() => undefined);

/** What a connection to a computer asks the Service first. Unanswered, it stays connecting. */
const CONNECTING = { "/api/auth/token": unanswered, "/v1/account/environments": unanswered };

/** Answers the requests whose path is listed; every other request fails like a lost network. */
function answer(responses: Readonly<Record<string, () => Response | Promise<Response>>>) {
  localStorage.setItem(`sigo-account:${SERVICE}`, "token");
  vi.mocked(fetch).mockImplementation(async (input) => {
    const respond = responses[new URL(new Request(input).url).pathname];
    if (!respond) throw new TypeError("Failed to fetch");
    return respond();
  });
}

/** The Mac answers with the Bot Nova. */
function serveNova() {
  const { client } = resolveEnvironmentSession({
    service: new URL(SERVICE),
    environmentId: MAC,
  })!;
  vi.spyOn(client, "rpc", "get").mockReturnValue(serveBots(MAC, { bot_nova00000001: "Nova" }));
}

const sidebar = () => screen.findByRole("complementary", { name: "Sidebar" });

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  localStorage.clear();
});

afterEach(() => vi.unstubAllGlobals());

test.each([
  ["has not answered", unanswered],
  ["fails", () => Response.json({ error: "internal_error" }, { status: 500 })],
  ["cannot be reached", () => Promise.reject(new TypeError("Failed to fetch"))],
])("Bots and their conversation open while the cloud usage %s", async (_name, usage) => {
  answer({ ...CONNECTING, "/v1/cloud/usage": usage });
  serveNova();
  renderAt(`/computers/${MAC}/bots/bot_nova00000001`);

  expect(await within(await sidebar()).findByRole("link", { name: "Nova" })).toBeVisible();
  expect(await screen.findByRole("main", { name: "Nova session" })).toBeVisible();
});

test("a failed cloud usage is asked again by its timer, not by every page that shows it", async () => {
  const usage = vi.fn(() => Response.json({ error: "internal_error" }, { status: 500 }));
  answer({ ...CONNECTING, "/v1/cloud/usage": usage });
  serveNova();
  const router = renderAt(`/computers/${MAC}`);
  const link = await within(await sidebar()).findByRole("link", { name: "Nova" });
  await waitFor(() => expect(usage).toHaveBeenCalled());
  const asked = usage.mock.calls.length;

  fireEvent.click(link);
  await waitFor(() => expect(router.state.location.pathname).toMatch(/\/bots\/bot_nova00000001$/));
  expect(await screen.findByRole("main", { name: "Nova session" })).toBeVisible();
  expect(usage).toHaveBeenCalledTimes(asked);
});

test("the Bots section loads, says when it could not, and is empty only once every computer answered", async () => {
  const presence = `/v1/environments/${VPS}/bot-presence`;
  let respond: (response: Response) => void = () => undefined;
  answer({ [presence]: () => new Promise((resolve) => (respond = resolve)) });
  renderAt("/", [computer(VPS, "Attic", false)]);
  const bots = within((await sidebar()).querySelector<HTMLElement>('[data-slot="sidebar-bots"]')!);
  expect(await bots.findByRole("status", { name: "Loading Bots" })).toBeVisible();
  expect(bots.queryByText("No Bots yet")).toBeNull();

  respond(Response.json({ error: "internal_error" }, { status: 500 }));
  expect(await bots.findByText("Could not load your Bots")).toBeVisible();

  answer({ [presence]: () => Response.json({ error: "snapshot_not_found" }, { status: 404 }) });
  fireEvent.click(bots.getByRole("button", { name: "Try again" }));
  expect(await bots.findByText("No Bots yet")).toBeVisible();
});

test("a computer whose Bots this browser cannot open does not count as one without Bots", async () => {
  answer({
    [`/v1/environments/${VPS}/bot-presence`]: () =>
      Response.json({
        environmentId: VPS,
        snapshotSeq: 1,
        keyId: null,
        cloudState: null,
        queuedCount: 0,
        quotaExhausted: false,
        updatedAt: 1,
        ciphertext: "sealed",
      }),
  });
  renderAt("/", [computer(VPS, "Attic", false)]);
  expect(await screen.findByText("Open a computer to see its Bots")).toBeVisible();
  expect(screen.queryByText("No Bots yet")).toBeNull();
});

test("Bots that their computer cannot serve say so alone, also before the cloud usage answers", async () => {
  answer({
    ...CONNECTING,
    "/v1/cloud/usage": unanswered,
    [`/v1/environments/${MAC}/bot-presence`]: () =>
      Response.json({ error: "snapshot_not_found" }, { status: 404 }),
  });
  const refuse = () => {
    throw new DaemonRpcError(
      StatusCode.FAILED_PRECONDITION,
      DOMAIN_CODES.STORE_MIGRATION_DRIFT,
      "bots has migration drift",
    );
  };
  const { client } = resolveEnvironmentSession({
    service: new URL(SERVICE),
    environmentId: MAC,
  })!;
  vi.spyOn(client, "rpc", "get").mockReturnValue(createFakeRpcClient(refuse, refuse));
  renderAt(`/computers/${MAC}`, [computer(MAC, "Studio")]);

  const bots = within((await sidebar()).querySelector<HTMLElement>('[data-slot="sidebar-bots"]')!);
  expect(await bots.findByText("Bots unavailable")).toBeVisible();
  expect(bots.getByText("Run sigo doctor on Studio to fix it.")).toBeVisible();
  expect(bots.queryByText("Could not load your Bots")).toBeNull();
});
